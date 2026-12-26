use std::io::Write;
use std::path::PathBuf;

use serde_json::Value;

/// Appends one approved, denied, or failed action to a local JSONL log.
///
/// The log stays on this PC. It is the durable record behind the confirmation
/// card, which is otherwise lost when the panel closes.
#[tauri::command]
pub async fn log_action(record: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || append(record))
        .await
        .map_err(|error| format!("Action log task failed: {error}"))?
}

fn append(record: Value) -> Result<(), String> {
    let base = std::env::var("LOCALAPPDATA")
        .or_else(|_| {
            std::env::var("USERPROFILE").map(|home| format!("{home}\\AppData\\Local"))
        })
        .map_err(|_| "Could not resolve LOCALAPPDATA.".to_string())?;

    let directory = PathBuf::from(base).join("Loupe AI");
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Could not create the action log folder: {error}"))?;

    let path = directory.join("actions.jsonl");
    let line = serde_json::to_string(&record)
        .map_err(|error| format!("Could not serialize the action log entry: {error}"))?;

    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("Could not open the action log: {error}"))?;

    writeln!(file, "{line}")
        .map_err(|error| format!("Could not write the action log: {error}"))?;

    Ok(())
}
