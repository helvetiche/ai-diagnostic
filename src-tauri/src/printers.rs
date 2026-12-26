use serde::{Deserialize, Serialize};

const MAX_NAME_LEN: usize = 200;
const MAX_DRIVER_LEN: usize = 260;
// Characters Windows rejects in a print queue name.
const INVALID_NAME_CHARS: [char; 10] = ['\\', '/', ':', ',', ';', '?', '*', '"', '<', '>'];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInstall {
    printer: String,
    port: String,
    driver: String,
    created_port: bool,
    already_installed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PsInstall {
    status: String,
    printer: String,
    port: String,
    driver: String,
    #[serde(default)]
    created_port: bool,
}

#[tauri::command]
pub async fn list_printer_drivers() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(drivers)
        .await
        .map_err(|error| format!("Printer driver task failed: {error}"))?
}

fn drivers() -> Result<Vec<String>, String> {
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
@(Get-PrinterDriver | Sort-Object -Property Name | Select-Object -ExpandProperty Name) | ConvertTo-Json -Compress
"#;

    let output = crate::logs::run_powershell(script)?;
    let output = output.trim();

    if output.is_empty() || output == "null" {
        return Ok(Vec::new());
    }

    if output.starts_with('[') {
        serde_json::from_str(output)
            .map_err(|error| format!("Could not read the installed printer drivers: {error}"))
    } else {
        serde_json::from_str::<String>(output)
            .map(|driver| vec![driver])
            .map_err(|error| format!("Could not read the installed printer drivers: {error}"))
    }
}

/// Creates a Standard TCP/IP port for a fixed address and adds the print queue.
///
/// The address is always static: the port is bound to the exact IP the tech
/// entered and never to a DHCP reservation. Values reach the fixed script
/// through environment variables, so no user text is interpolated into the
/// command.
#[tauri::command]
pub async fn install_printer(
    ip: String,
    name: String,
    driver: String,
) -> Result<PrinterInstall, String> {
    let ip = normalize_ip(&ip)?;
    let name = normalize_name(&name)?;
    let driver = normalize_driver(&driver)?;

    tauri::async_runtime::spawn_blocking(move || install(&ip, &name, &driver))
        .await
        .map_err(|error| format!("Printer install task failed: {error}"))?
}

fn normalize_ip(value: &str) -> Result<String, String> {
    value
        .trim()
        .parse::<std::net::Ipv4Addr>()
        .map(|address| address.to_string())
        .map_err(|_| format!("{value} is not a valid IPv4 address"))
}

fn normalize_name(value: &str) -> Result<String, String> {
    let name = value.trim();

    if name.is_empty() {
        return Err("The printer name is empty.".to_string());
    }

    if name.chars().count() > MAX_NAME_LEN {
        return Err("The printer name is too long.".to_string());
    }

    if name
        .chars()
        .any(|character| character.is_control() || INVALID_NAME_CHARS.contains(&character))
    {
        return Err("The printer name contains a character Windows does not allow.".to_string());
    }

    Ok(name.to_string())
}

fn normalize_driver(value: &str) -> Result<String, String> {
    let driver = value.trim();

    if driver.is_empty() {
        return Err("Select an installed printer driver.".to_string());
    }

    if driver.chars().count() > MAX_DRIVER_LEN || driver.chars().any(char::is_control) {
        return Err("The printer driver name is not valid.".to_string());
    }

    Ok(driver.to_string())
}

fn install(ip: &str, name: &str, driver: &str) -> Result<PrinterInstall, String> {
    let script = r#"
$ErrorActionPreference = 'Stop'
$ip = $env:LOUPE_AI_PRINTER_IP
$queue = $env:LOUPE_AI_PRINTER_NAME
$driver = $env:LOUPE_AI_PRINTER_DRIVER
$port = "IP_$ip"

if (-not (Get-PrinterDriver -Name $driver -ErrorAction SilentlyContinue)) {
  throw "The driver '$driver' is not installed on this PC."
}

$existing = Get-Printer -Name $queue -ErrorAction SilentlyContinue
if ($existing) {
  if ($existing.PortName -eq $port) {
    [ordered]@{ status = 'already'; printer = $queue; port = $port; driver = $existing.DriverName; createdPort = $false } | ConvertTo-Json -Compress
    exit 0
  }
  throw "A printer named '$queue' already exists on another port."
}

$createdPort = $false
if (-not (Get-PrinterPort -Name $port -ErrorAction SilentlyContinue)) {
  Add-PrinterPort -Name $port -PrinterHostAddress $ip -PortNumber 9100 -ErrorAction Stop | Out-Null
  $createdPort = $true
}

Add-Printer -Name $queue -DriverName $driver -PortName $port -ErrorAction Stop | Out-Null

# Re-read the queue so the result reflects what Windows actually installed.
$check = Get-Printer -Name $queue -ErrorAction Stop
if ($check.PortName -ne $port) {
  throw "The print queue was created on an unexpected port."
}

[ordered]@{ status = 'installed'; printer = $queue; port = $port; driver = $check.DriverName; createdPort = $createdPort } | ConvertTo-Json -Compress
"#;

    let output = crate::logs::run_powershell_with_env(
        script,
        &[
            ("LOUPE_AI_PRINTER_IP", ip),
            ("LOUPE_AI_PRINTER_NAME", name),
            ("LOUPE_AI_PRINTER_DRIVER", driver),
        ],
    )?;

    let parsed: PsInstall = serde_json::from_str(output.trim())
        .map_err(|error| format!("Could not read the printer install result: {error}"))?;

    Ok(PrinterInstall {
        printer: parsed.printer,
        port: parsed.port,
        driver: parsed.driver,
        created_port: parsed.created_port,
        already_installed: parsed.status == "already",
    })
}
