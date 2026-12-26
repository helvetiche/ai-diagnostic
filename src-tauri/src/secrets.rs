use std::collections::HashMap;

use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::ERROR_NOT_FOUND;
use windows::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
    CRED_TYPE_GENERIC,
};

const TARGET_PREFIX: &str = "Loupe AI/AI/";
const PROVIDERS: [&str; 3] = ["openrouter", "opencode", "opencode-go"];

fn target_name(provider: &str) -> Vec<u16> {
    format!("{TARGET_PREFIX}{provider}")
        .encode_utf16()
        .chain(Some(0))
        .collect()
}

/// Reads one provider key from Windows Credential Manager.
fn read_key(provider: &str) -> Result<Option<String>, String> {
    let target = target_name(provider);
    let mut credential: *mut CREDENTIALW = std::ptr::null_mut();

    let read =
        unsafe { CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut credential) };
    if let Err(error) = read {
        if error.code().0 as u32 == ERROR_NOT_FOUND.0 {
            return Ok(None);
        }
        return Err(format!("Credential Manager read failed: {error}"));
    }

    if credential.is_null() {
        return Ok(None);
    }

    let credential = unsafe { &*credential };
    let bytes = if credential.CredentialBlobSize == 0 || credential.CredentialBlob.is_null() {
        &[][..]
    } else {
        unsafe {
            std::slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            )
        }
    };
    let value = String::from_utf8_lossy(bytes).into_owned();
    unsafe {
        CredFree(credential as *const CREDENTIALW as *const core::ffi::c_void);
    }
    Ok(Some(value))
}

fn write_key(provider: &str, key: &str) -> Result<(), String> {
    let mut target = target_name(provider);
    let mut blob = key.as_bytes().to_vec();
    let mut credential = CREDENTIALW::default();
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = PWSTR(target.as_mut_ptr());
    credential.CredentialBlobSize = blob.len() as u32;
    credential.CredentialBlob = blob.as_mut_ptr();
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;

    unsafe { CredWriteW(&credential, 0) }
        .map_err(|error| format!("Credential Manager write failed: {error}"))
}

fn delete_key(provider: &str) -> Result<(), String> {
    let target = target_name(provider);
    let deleted = unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) };
    if let Err(error) = deleted {
        if error.code().0 as u32 != ERROR_NOT_FOUND.0 {
            return Err(format!("Credential Manager delete failed: {error}"));
        }
    }
    Ok(())
}

/// Loads every stored provider key. Missing entries are simply absent.
#[tauri::command]
pub fn ai_keys_load() -> Result<HashMap<String, String>, String> {
    let mut keys = HashMap::new();

    for provider in PROVIDERS {
        if let Some(key) = read_key(provider)? {
            if !key.is_empty() {
                keys.insert(provider.to_string(), key);
            }
        }
    }

    Ok(keys)
}

/// Saves or clears one provider key. An empty key deletes the entry.
#[tauri::command]
pub fn ai_key_save(provider: String, key: String) -> Result<(), String> {
    if !PROVIDERS.contains(&provider.as_str()) {
        return Err("Unknown AI provider.".to_string());
    }

    if key.is_empty() {
        delete_key(&provider)
    } else {
        write_key(&provider, &key)
    }
}
