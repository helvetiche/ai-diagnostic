use serde::{Deserialize, Serialize};

const BATTERY_REPORT_SCRIPT: &str = r#"
$path = Join-Path $env:TEMP ("loupe-ai-battery-" + [guid]::NewGuid().ToString('N') + ".xml")
try {
  & powercfg.exe /batteryreport /xml /output $path | Out-Null
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $path)) {
    throw "powercfg could not create the battery report."
  }

  [xml]$doc = Get-Content -LiteralPath $path -Raw
  $root = $doc.BatteryReport

  $batteries = @()
  foreach ($b in @($root.Batteries.Battery)) {
    if ($null -eq $b) { continue }
    $design = if ($b.DesignCapacity -and [int]$b.DesignCapacity -gt 0) { [int]$b.DesignCapacity } else { $null }
    $full = if ($b.FullChargeCapacity -and [int]$b.FullChargeCapacity -gt 0) { [int]$b.FullChargeCapacity } else { $null }
    $cycle = if ($null -ne $b.CycleCount -and "$($b.CycleCount)" -ne '') { [int]$b.CycleCount } else { $null }
    $batteries += [ordered]@{
      id = if ($b.Id) { [string]$b.Id } else { $null }
      manufacturer = if ($b.Manufacturer) { [string]$b.Manufacturer } else { $null }
      chemistry = if ($b.Chemistry) { [string]$b.Chemistry } else { $null }
      designCapacity = $design
      fullChargeCapacity = $full
      healthPercent = if ($null -ne $design -and $null -ne $full) { [math]::Round(($full / $design) * 100) } else { $null }
      cycleCount = $cycle
    }
  }

  $usage = @()
  $onBatteryTicks = 0.0
  foreach ($u in @($root.RecentUsage.UsageEntry)) {
    if ($null -eq $u) { continue }
    $ac = [string]$u.Ac -eq '1'
    $duration = if ($u.Duration) { [double]$u.Duration } else { 0.0 }
    if (-not $ac -and [string]$u.EntryType -eq 'Active') { $onBatteryTicks += $duration }
    $usage += [ordered]@{
      timestamp = if ($u.Timestamp) { [string]$u.Timestamp } else { $null }
      localTimestamp = if ($u.LocalTimestamp) { [string]$u.LocalTimestamp } else { $null }
      entryType = if ($u.EntryType) { [string]$u.EntryType } else { $null }
      ac = $ac
      chargeCapacity = if ($null -ne $u.ChargeCapacity -and "$($u.ChargeCapacity)" -ne '') { [int]$u.ChargeCapacity } else { $null }
      discharge = if ($null -ne $u.Discharge -and "$($u.Discharge)" -ne '') { [int]$u.Discharge } else { $null }
      fullChargeCapacity = if ($null -ne $u.FullChargeCapacity -and "$($u.FullChargeCapacity)" -ne '') { [int]$u.FullChargeCapacity } else { $null }
    }
  }

  $designRuntime = $null
  $fullRuntime = $null
  try {
    $value = [string]$root.RuntimeEstimates.DesignCapacity.ActiveRuntime
    if ($value) { $designRuntime = [math]::Round([System.Xml.XmlConvert]::ToTimeSpan($value).TotalMinutes) }
  } catch { }
  try {
    $value = [string]$root.RuntimeEstimates.FullChargeCapacity.ActiveRuntime
    if ($value) { $fullRuntime = [math]::Round([System.Xml.XmlConvert]::ToTimeSpan($value).TotalMinutes) }
  } catch { }

  $recent = @($usage | Select-Object -Last 24)

  [ordered]@{
    scanTime = if ($root.ReportInformation.ScanTime) { [string]$root.ReportInformation.ScanTime } else { $null }
    usageStartTime = if ($root.ReportInformation.ReportStartTime) { [string]$root.ReportInformation.ReportStartTime } else { $null }
    usageWindowDays = if ($root.ReportInformation.ReportDuration) { [int]$root.ReportInformation.ReportDuration } else { $null }
    batteries = @($batteries)
    designRuntimeMinutes = $designRuntime
    fullRuntimeMinutes = $fullRuntime
    usageEntryCount = @($usage).Count
    onBatteryMinutes = if ($onBatteryTicks -gt 0) { [math]::Round($onBatteryTicks / 600000000) } else { 0 }
    recentUsage = $recent
  } | ConvertTo-Json -Compress -Depth 5
} finally {
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}
"#;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryReportBattery {
    pub id: Option<String>,
    pub manufacturer: Option<String>,
    pub chemistry: Option<String>,
    pub design_capacity: Option<u32>,
    pub full_charge_capacity: Option<u32>,
    pub health_percent: Option<u32>,
    pub cycle_count: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryReportUsage {
    pub timestamp: Option<String>,
    pub local_timestamp: Option<String>,
    pub entry_type: Option<String>,
    pub ac: Option<bool>,
    pub charge_capacity: Option<i32>,
    pub discharge: Option<i32>,
    pub full_charge_capacity: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryReport {
    pub scan_time: Option<String>,
    pub usage_start_time: Option<String>,
    pub usage_window_days: Option<u32>,
    pub batteries: Vec<BatteryReportBattery>,
    pub design_runtime_minutes: Option<u32>,
    pub full_runtime_minutes: Option<u32>,
    pub usage_entry_count: u32,
    pub on_battery_minutes: Option<u32>,
    pub recent_usage: Vec<BatteryReportUsage>,
}

#[tauri::command]
pub async fn battery_report() -> Result<BatteryReport, String> {
    tauri::async_runtime::spawn_blocking(collect)
        .await
        .map_err(|error| format!("Battery report task failed: {error}"))?
}

fn collect() -> Result<BatteryReport, String> {
    let output = crate::logs::run_powershell(BATTERY_REPORT_SCRIPT)?;
    if output.trim().is_empty() {
        return Err("The battery report returned no data.".to_string());
    }

    serde_json::from_str(output.trim())
        .map_err(|error| format!("Could not read the battery report: {error}"))
}
