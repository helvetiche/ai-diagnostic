use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::System::Services::{
    CloseServiceHandle, ControlService, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx,
    StartServiceW, SC_HANDLE, SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_CONTINUE_PENDING,
    SERVICE_CONTROL_STOP, SERVICE_PAUSE_PENDING, SERVICE_PAUSED, SERVICE_QUERY_STATUS,
    SERVICE_RUNNING, SERVICE_START, SERVICE_START_PENDING, SERVICE_STATUS,
    SERVICE_STATUS_PROCESS, SERVICE_STOP, SERVICE_STOP_PENDING, SERVICE_STOPPED,
};
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;
use wmi::WMIConnection;

const ACTION_TIMEOUT: Duration = Duration::from_secs(20);

const SERVICES_KEY: &str = r"SYSTEM\CurrentControlSet\Services";

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Win32Service {
    name: Option<String>,
    display_name: Option<String>,
    description: Option<String>,
    state: Option<String>,
    status: Option<String>,
    start_mode: Option<String>,
    start_name: Option<String>,
    process_id: Option<u32>,
    path_name: Option<String>,
    service_type: Option<String>,
    exit_code: Option<u32>,
    delayed_auto_start: Option<bool>,
    accept_stop: Option<bool>,
    accept_pause: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub state: String,
    pub status: String,
    pub start_mode: String,
    pub start_name: String,
    pub process_id: Option<u32>,
    pub path_name: String,
    pub service_type: String,
    pub exit_code: Option<u32>,
    pub delayed_auto_start: bool,
    pub accept_stop: bool,
    pub accept_pause: bool,
    pub dependencies: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceListSnapshot {
    pub sampled_at: u64,
    pub services: Vec<ServiceInfo>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn service_dependencies(hklm: &RegKey, name: &str) -> Vec<String> {
    let path = format!(r"{SERVICES_KEY}\{name}");
    let Ok(key) = hklm.open_subkey_with_flags(path, KEY_READ) else {
        return Vec::new();
    };

    key.get_value::<Vec<String>, _>("DependOnService")
        .unwrap_or_default()
}

struct ServiceHandle(SC_HANDLE);

impl Drop for ServiceHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseServiceHandle(self.0);
        }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn state_label(state: u32) -> &'static str {
    if state == SERVICE_STOPPED.0 {
        "stopped"
    } else if state == SERVICE_START_PENDING.0 {
        "starting"
    } else if state == SERVICE_STOP_PENDING.0 {
        "stopping"
    } else if state == SERVICE_RUNNING.0 {
        "running"
    } else if state == SERVICE_PAUSED.0 {
        "paused"
    } else if state == SERVICE_CONTINUE_PENDING.0 {
        "resuming"
    } else if state == SERVICE_PAUSE_PENDING.0 {
        "pausing"
    } else {
        "in an unknown state"
    }
}

fn open_service(name: &str, access: u32) -> Result<(ServiceHandle, ServiceHandle), String> {
    let manager = unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) }
        .map_err(|error| format!("Windows could not open the Service Control Manager: {error}"))?;
    let manager = ServiceHandle(manager);

    let service_name = wide(name);
    let service = unsafe { OpenServiceW(manager.0, PCWSTR(service_name.as_ptr()), access) }
        .map_err(|error| format!("Windows could not open {name}: {error}"))?;

    Ok((manager, ServiceHandle(service)))
}

fn service_state(service: SC_HANDLE) -> Result<u32, String> {
    let mut status = SERVICE_STATUS_PROCESS::default();
    let mut needed = 0u32;
    let buffer = unsafe {
        std::slice::from_raw_parts_mut(
            (&mut status as *mut SERVICE_STATUS_PROCESS).cast::<u8>(),
            std::mem::size_of::<SERVICE_STATUS_PROCESS>(),
        )
    };

    unsafe {
        QueryServiceStatusEx(
            service,
            SC_STATUS_PROCESS_INFO,
            Some(buffer),
            &mut needed as *mut u32,
        )
    }
    .map_err(|error| format!("Windows could not read the service state: {error}"))?;

    Ok(status.dwCurrentState.0)
}

fn wait_for_state(
    name: &str,
    service: SC_HANDLE,
    desired: u32,
    timeout: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;

    loop {
        let state = service_state(service)?;
        if state == desired {
            return Ok(());
        }
        if desired == SERVICE_RUNNING.0 && state == SERVICE_STOPPED.0 {
            return Err(format!("{name} stopped before it reached the running state."));
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "{name} did not reach the {} state. Last state: {}.",
                state_label(desired),
                state_label(state)
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn stop_control(service: SC_HANDLE, name: &str) -> Result<(), String> {
    let mut status = SERVICE_STATUS::default();
    unsafe { ControlService(service, SERVICE_CONTROL_STOP, &mut status as *mut SERVICE_STATUS) }
        .map_err(|error| format!("Windows could not stop {name}: {error}"))
}

fn start_control(service: SC_HANDLE, name: &str) -> Result<(), String> {
    unsafe { StartServiceW(service, None::<&[PCWSTR]>) }
        .map_err(|error| format!("Windows could not start {name}: {error}"))
}

#[tauri::command]
pub async fn start_service(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_manager, service) =
            open_service(&name, SERVICE_START | SERVICE_QUERY_STATUS)?;
        let state = service_state(service.0)?;

        if state == SERVICE_RUNNING.0 {
            return Ok(());
        }
        if state == SERVICE_START_PENDING.0 {
            return wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT);
        }
        if state != SERVICE_STOPPED.0 {
            return Err(format!("{name} is {}, not stopped.", state_label(state)));
        }

        start_control(service.0, &name)?;
        wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT)
    })
    .await
    .map_err(|error| format!("Service start task failed: {error}"))?
}

#[tauri::command]
pub async fn stop_service(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_manager, service) =
            open_service(&name, SERVICE_STOP | SERVICE_QUERY_STATUS)?;
        let state = service_state(service.0)?;

        if state == SERVICE_STOPPED.0 {
            return Ok(());
        }
        if state == SERVICE_STOP_PENDING.0 {
            return wait_for_state(&name, service.0, SERVICE_STOPPED.0, ACTION_TIMEOUT);
        }
        if state == SERVICE_START_PENDING.0 {
            wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT)?;
        }

        stop_control(service.0, &name)?;
        wait_for_state(&name, service.0, SERVICE_STOPPED.0, ACTION_TIMEOUT)
    })
    .await
    .map_err(|error| format!("Service stop task failed: {error}"))?
}

#[tauri::command]
pub async fn restart_service(name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_manager, service) = open_service(
            &name,
            SERVICE_START | SERVICE_STOP | SERVICE_QUERY_STATUS,
        )?;
        let mut state = service_state(service.0)?;

        if state == SERVICE_STOPPED.0 {
            return Err(format!("{name} is stopped. Start it instead."));
        }
        if state == SERVICE_START_PENDING.0 {
            wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT)?;
            state = service_state(service.0)?;
        }
        if state == SERVICE_STOP_PENDING.0 {
            wait_for_state(&name, service.0, SERVICE_STOPPED.0, ACTION_TIMEOUT)?;
            start_control(service.0, &name)?;
            return wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT);
        }

        stop_control(service.0, &name)?;
        wait_for_state(&name, service.0, SERVICE_STOPPED.0, ACTION_TIMEOUT)?;
        start_control(service.0, &name)?;
        wait_for_state(&name, service.0, SERVICE_RUNNING.0, ACTION_TIMEOUT)
    })
    .await
    .map_err(|error| format!("Service restart task failed: {error}"))?
}

#[tauri::command]
pub async fn list_services() -> Result<ServiceListSnapshot, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let wmi = WMIConnection::new().map_err(|error| {
            format!("Windows Management Instrumentation is unavailable: {error}")
        })?;

        let rows: Vec<Win32Service> = wmi
            .raw_query(
                "SELECT Name, DisplayName, Description, State, Status, StartMode, StartName, \
                 ProcessId, PathName, ServiceType, ExitCode, DelayedAutoStart, AcceptStop, \
                 AcceptPause FROM Win32_Service",
            )
            .map_err(|error| format!("Windows could not read the service list: {error}"))?;

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let mut services: Vec<ServiceInfo> = rows
            .into_iter()
            .filter_map(|row| {
                let name = row.name.unwrap_or_default().trim().to_string();
                if name.is_empty() {
                    return None;
                }

                let display_name = row
                    .display_name
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| name.clone());
                let dependencies = service_dependencies(&hklm, &name);

                Some(ServiceInfo {
                    name,
                    display_name,
                    description: row.description.unwrap_or_default().trim().to_string(),
                    state: row.state.unwrap_or_else(|| "Unknown".to_string()),
                    status: row.status.unwrap_or_default(),
                    start_mode: row.start_mode.unwrap_or_else(|| "Unknown".to_string()),
                    start_name: row.start_name.unwrap_or_default(),
                    process_id: row.process_id.filter(|process_id| *process_id > 0),
                    path_name: row.path_name.unwrap_or_default(),
                    service_type: row.service_type.unwrap_or_default(),
                    exit_code: row.exit_code,
                    delayed_auto_start: row.delayed_auto_start.unwrap_or(false),
                    accept_stop: row.accept_stop.unwrap_or(false),
                    accept_pause: row.accept_pause.unwrap_or(false),
                    dependencies,
                })
            })
            .collect();

        services.sort_by(|a, b| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
                .then_with(|| a.name.cmp(&b.name))
        });

        Ok(ServiceListSnapshot {
            sampled_at: now_ms(),
            services,
        })
    })
    .await
    .map_err(|error| format!("Service inventory task failed: {error}"))?
}
