use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};

/// Ends a process with the current user's rights. Windows refuses protected or
/// higher-integrity processes, and that error is returned to the caller.
#[tauri::command]
pub async fn terminate_process(pid: u32) -> Result<(), String> {
    if pid == 0 || pid == 4 || pid == std::process::id() {
        return Err("Windows and this app cannot be stopped from here.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || terminate(pid))
        .await
        .map_err(|error| format!("Process stop task failed: {error}"))?
}

fn terminate(pid: u32) -> Result<(), String> {
    let handle = unsafe { OpenProcess(PROCESS_TERMINATE, false, pid) }.map_err(|error| {
        format!("Windows could not open process {pid}. It may be protected or owned by another account: {error}")
    })?;

    let result = unsafe { TerminateProcess(handle, 1) };
    let _ = unsafe { CloseHandle(handle) };

    result.map_err(|error| format!("Windows could not stop process {pid}: {error}"))
}
