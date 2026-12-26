use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const MAX_PATHS: usize = 100;
const MAX_PATH_LEN: usize = 1024;

/// `Get-AuthenticodeSignature` calls WinVerifyTrust and returns a status per
/// file. Paths arrive through a temp JSON file so long lists never reach the
/// command line or the environment block.
const SIGNATURE_SCRIPT: &str = r#"
$paths = Get-Content -LiteralPath $env:WIT_SIG_FILE -Raw | ConvertFrom-Json
$items = foreach ($p in @($paths)) {
  if ([string]::IsNullOrWhiteSpace([string]$p)) { continue }
  $candidate = [System.Environment]::ExpandEnvironmentVariables([string]$p)
  if ($candidate -like '\SystemRoot\*') {
    $candidate = $env:SystemRoot + $candidate.Substring(11)
  }
  try {
    $sig = Get-AuthenticodeSignature -LiteralPath $candidate -ErrorAction Stop
    [pscustomobject]@{
      path = [string]$candidate
      status = [string]$sig.Status
      signer = if ($null -ne $sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { $null }
    }
  } catch {
    [pscustomobject]@{ path = [string]$candidate; status = 'Unreadable'; signer = $null }
  }
}
$json = foreach ($item in @($items)) { $item | ConvertTo-Json -Compress -Depth 3 }
'[' + ($json -join ',') + ']'
"#;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureResult {
    pub path: String,
    pub status: String,
    pub signer: Option<String>,
}

#[tauri::command]
pub async fn check_signatures(paths: Vec<String>) -> Result<Vec<SignatureResult>, String> {
    tauri::async_runtime::spawn_blocking(move || collect(paths))
        .await
        .map_err(|error| format!("Signature check task failed: {error}"))?
}

fn collect(paths: Vec<String>) -> Result<Vec<SignatureResult>, String> {
    let mut seen = HashSet::new();
    let mut clean = Vec::new();

    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_PATH_LEN {
            continue;
        }
        if seen.insert(trimmed.to_ascii_lowercase()) {
            clean.push(trimmed.to_string());
        }
        if clean.len() >= MAX_PATHS {
            break;
        }
    }

    if clean.is_empty() {
        return Ok(Vec::new());
    }

    let payload = serde_json::to_string(&clean).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let file = std::env::temp_dir().join(format!(
        "loupe-ai-signatures-{}-{stamp}.json",
        std::process::id()
    ));

    std::fs::write(&file, payload)
        .map_err(|error| format!("Could not stage the signature check: {error}"))?;

    let file_path = file.to_string_lossy().into_owned();
    let output = crate::logs::run_powershell_with_env(
        SIGNATURE_SCRIPT,
        &[("WIT_SIG_FILE", file_path.as_str())],
    );
    let _ = std::fs::remove_file(&file);

    let output = output?;
    if output.trim().is_empty() {
        return Ok(Vec::new());
    }

    serde_json::from_str(output.trim())
        .map_err(|error| format!("Could not read the signature results: {error}"))
}
