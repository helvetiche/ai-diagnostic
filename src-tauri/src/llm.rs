use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const USER_AGENT: &str = "WIT-RCS/0.1";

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
) -> Result<String, String> {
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
) -> Result<String, String> {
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

    let agent = ureq::AgentBuilder::new()
        .user_agent(USER_AGENT)
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build();

    let mut request = agent
        .post(&url)
        .set("Content-Type", "application/json")
        .set("X-Title", "WIT-RCS");

    if let Some(key) = api_key {
        if !key.trim().is_empty() {
            request = request.set("Authorization", &format!("Bearer {}", key.trim()));
        }
    }

    // OpenCode Go routes and caches by a stable per-conversation session id.
    if let Some(session) = session_id {
        if !session.trim().is_empty() {
            request = request.set("x-opencode-session", session.trim());
        }
    }

    let response = request.send_json(body).map_err(|error| match error {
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
    })?;

    let json: Value = response
        .into_json()
        .map_err(|error| format!("Invalid {label} response: {error}"))?;

    let content = json
        .get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"));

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

    if content.is_empty() {
        if let Some(error) = json.get("error") {
            return Err(error.to_string());
        }
        return Err(format!("{label} returned an empty reply."));
    }

    Ok(content)
}

#[tauri::command]
pub fn save_markdown(title: String, content: String) -> Result<String, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|e| e.to_string())?;
    let directory = std::path::Path::new(&home).join("Documents").join("WIT-RCS");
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
        "wit-rcs".to_string()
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
