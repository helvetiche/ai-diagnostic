use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const USER_AGENT: &str = "Loupe AI/0.1";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    pub content: String,
    pub tokens: Option<i64>,
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    /// Provider-reported charge in USD for this request, when available.
    pub cost_usd: Option<f64>,
    /// Raw OpenAI-style `tool_calls` array, forwarded to the agent loop.
    pub tool_calls: Option<Value>,
    pub finish_reason: Option<String>,
}

fn is_opencode_url(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    let host = rest.split(|c| c == '/' || c == ':').next().unwrap_or_default();
    host == "opencode.ai" || host.ends_with(".opencode.ai")
}

/// The OpenCode database that holds the credential store, when this machine
/// has OpenCode installed and signed in.
fn opencode_database() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        candidates.push(
            PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("opencode")
                .join("opencode.db"),
        );
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("opencode").join("opencode.db"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// The API key OpenCode itself is signed in with on this machine.
///
/// Lets the app use an existing OpenCode sign-in without asking the tech to
/// paste a second copy of the key. Credentials never leave the Rust side.
fn stored_opencode_key() -> Option<String> {
    if let Ok(raw) = std::env::var("OPENCODE_API_KEY") {
        let key = raw.trim();
        if !key.is_empty() {
            return Some(key.to_string());
        }
    }

    let path = opencode_database()?;
    let connection =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .ok()?;

    let stored: Option<String> = connection
        .query_row(
            "select value from credential where integration_id = 'opencode' and active = 1 \
             order by time_updated desc limit 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .ok()?;

    let value: Value = serde_json::from_str(&stored?).ok()?;
    value
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string)
}

/// Prefer the key typed into settings. When that is empty, OpenCode requests
/// fall back to the key OpenCode already stores on this machine.
fn resolve_api_key(url: &str, api_key: Option<String>) -> Option<String> {
    match api_key {
        Some(key) if !key.trim().is_empty() => Some(key.trim().to_string()),
        _ if is_opencode_url(url) => stored_opencode_key(),
        _ => None,
    }
}

fn describe_request_error(label: &str, error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(status, response) => {
            let detail = response.into_string().unwrap_or_default();
            let detail = detail.trim();
            if detail.is_empty() {
                format!("{label} returned HTTP {status}")
            } else {
                format!("{label} returned HTTP {status}: {detail}")
            }
        }
        other => format!("Could not reach {label}: {other}"),
    }
}

/// Send one chat-completions request to an OpenAI-compatible provider.
///
/// `ureq` is blocking, so the work is pushed to the blocking thread pool.
/// OpenCode inference sends no CORS headers (and rejects the browser
/// preflight), so that provider uses this command instead of WebView fetch.
#[tauri::command]
pub async fn ai_chat(
    url: String,
    api_key: Option<String>,
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
    max_tokens: i64,
    session_id: Option<String>,
    provider: Option<String>,
    tools: Option<Value>,
    tool_choice: Option<String>,
) -> Result<ChatReply, String> {
    tauri::async_runtime::spawn_blocking(move || {
        request_chat(
            url,
            api_key,
            model,
            messages,
            temperature,
            max_tokens,
            session_id,
            provider,
            tools,
            tool_choice,
        )
    })
    .await
    .map_err(|error| format!("AI request task failed: {error}"))?
}

fn request_chat(
    url: String,
    api_key: Option<String>,
    model: String,
    messages: Vec<Value>,
    temperature: Option<f64>,
    max_tokens: i64,
    session_id: Option<String>,
    provider: Option<String>,
    tools: Option<Value>,
    tool_choice: Option<String>,
) -> Result<ChatReply, String> {
    let label = provider.unwrap_or_else(|| "AI provider".to_string());
    let mut body = json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
    });

    // Reasoning models reject `temperature`, so the caller sends None for them.
    if let Some(value) = temperature {
        body["temperature"] = json!(value);
    }

    // Tool definitions are only sent when the selected model accepts them.
    if let Some(value) = tools {
        if value.as_array().is_some_and(|items| !items.is_empty()) {
            body["tools"] = value;
            body["tool_choice"] = json!(tool_choice.unwrap_or_else(|| "auto".to_string()));
        }
    }

    let agent = ureq::AgentBuilder::new()
        .user_agent(USER_AGENT)
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build();

    let mut request = agent
        .post(&url)
        .set("Content-Type", "application/json")
        .set("X-Title", "Loupe AI");

    if let Some(key) = resolve_api_key(&url, api_key) {
        request = request.set("Authorization", &format!("Bearer {key}"));
    }

    // OpenCode Go routes and caches by a stable per-conversation session id.
    if let Some(session) = session_id {
        if !session.trim().is_empty() {
            request = request.set("x-opencode-session", session.trim());
        }
    }

    let response = request
        .send_json(body)
        .map_err(|error| describe_request_error(&label, error))?;

    let json: Value = response
        .into_json()
        .map_err(|error| format!("Invalid {label} response: {error}"))?;

    let choice = json.get("choices").and_then(|choices| choices.get(0));
    let message = choice.and_then(|value| value.get("message"));
    let content = message.and_then(|value| value.get("content"));

    // Chat completions normally return a string. Some providers return an
    // array of content parts; keep the text parts in that case.
    let content = match content {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|text| text.as_str()))
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_string(),
        _ => String::new(),
    };

    // Tool-call replies legitimately carry no text. An empty reply with no
    // tool calls is still an error.
    let tool_calls = message
        .and_then(|value| value.get("tool_calls"))
        .filter(|value| value.as_array().is_some_and(|items| !items.is_empty()))
        .cloned();

    if content.is_empty() && tool_calls.is_none() {
        if let Some(error) = json.get("error") {
            return Err(error.to_string());
        }
        return Err(format!("{label} returned an empty reply."));
    }

    let finish_reason = choice
        .and_then(|value| value.get("finish_reason"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let usage = json.get("usage");
    let tokens = usage
        .and_then(|value| value.get("total_tokens"))
        .and_then(Value::as_i64);
    let prompt_tokens = usage
        .and_then(|value| value.get("prompt_tokens"))
        .and_then(Value::as_i64);
    let completion_tokens = usage
        .and_then(|value| value.get("completion_tokens"))
        .and_then(Value::as_i64);
    let cost_usd = usage
        .and_then(|value| value.get("cost").or_else(|| value.get("total_cost")))
        .and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
        });

    Ok(ChatReply {
        content,
        tokens,
        prompt_tokens,
        completion_tokens,
        cost_usd,
        tool_calls,
        finish_reason,
    })
}

/// GET a provider's model list. OpenCode inference has no CORS headers, so the
/// settings drawer cannot fetch this from the WebView directly.
#[tauri::command]
pub async fn ai_models(
    url: String,
    api_key: Option<String>,
    provider: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || request_models(url, api_key, provider))
        .await
        .map_err(|error| format!("AI request task failed: {error}"))?
}

fn request_models(
    url: String,
    api_key: Option<String>,
    provider: Option<String>,
) -> Result<String, String> {
    let label = provider.unwrap_or_else(|| "AI provider".to_string());
    let agent = ureq::AgentBuilder::new()
        .user_agent(USER_AGENT)
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build();

    let mut request = agent.get(&url);
    if let Some(key) = resolve_api_key(&url, api_key) {
        request = request.set("Authorization", &format!("Bearer {key}"));
    }

    let response = request
        .call()
        .map_err(|error| describe_request_error(&label, error))?;

    response
        .into_string()
        .map_err(|error| format!("Invalid {label} response: {error}"))
}

#[tauri::command]
pub fn save_markdown(title: String, content: String) -> Result<String, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|e| e.to_string())?;
    let directory = std::path::Path::new(&home).join("Documents").join("Loupe AI");
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;

    let safe_title: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_title = if safe_title.is_empty() {
        "loupe-ai".to_string()
    } else {
        safe_title
    };
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = directory.join(format!("{safe_title}-{stamp}.md"));

    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}
