use std::fs;
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

const DB_FILE: &str = "loupe-ai.db";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDevice {
    ip: String,
    label: String,
    category: String,
    model: Option<String>,
    location: Option<String>,
    serial: Option<String>,
    note: Option<String>,
    previous_ip: Option<String>,
}

pub struct DeviceStore {
    connection: Mutex<Connection>,
}

impl DeviceStore {
    pub fn open(app: &AppHandle) -> Result<Self, String> {
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Cannot find the app data directory: {error}"))?;

        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create the app data directory: {error}"))?;

        let connection = Connection::open(directory.join(DB_FILE))
            .map_err(|error| format!("Cannot open the device store: {error}"))?;

        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS devices (
                    ip TEXT PRIMARY KEY,
                    label TEXT NOT NULL,
                    category TEXT NOT NULL,
                    model TEXT,
                    location TEXT,
                    serial TEXT,
                    note TEXT,
                    previous_ip TEXT
                );",
            )
            .map_err(|error| format!("Cannot prepare the device store: {error}"))?;

        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "The device store is unavailable".to_string())
    }
}

#[tauri::command]
pub fn list_devices(store: State<'_, DeviceStore>) -> Result<Vec<StoredDevice>, String> {
    let connection = store.lock()?;
    let mut statement = connection
        .prepare(
            "SELECT ip, label, category, model, location, serial, note, previous_ip FROM devices",
        )
        .map_err(|error| error.to_string())?;

    let devices = statement
        .query_map([], |row| {
            Ok(StoredDevice {
                ip: row.get(0)?,
                label: row.get(1)?,
                category: row.get(2)?,
                model: row.get(3)?,
                location: row.get(4)?,
                serial: row.get(5)?,
                note: row.get(6)?,
                previous_ip: row.get(7)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    Ok(devices)
}

/// Replaces the stored catalog in one transaction.
///
/// The catalog is small and fully owned by this app, so a whole-list replace
/// keeps the store in sync with the screen without tracking per-row diffs.
#[tauri::command]
pub fn save_device_catalog(
    store: State<'_, DeviceStore>,
    devices: Vec<StoredDevice>,
) -> Result<(), String> {
    let mut connection = store.lock()?;
    let transaction = connection.transaction().map_err(|error| error.to_string())?;

    transaction
        .execute("DELETE FROM devices", [])
        .map_err(|error| error.to_string())?;

    {
        let mut statement = transaction
            .prepare(
                "INSERT INTO devices (ip, label, category, model, location, serial, note, previous_ip)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(|error| error.to_string())?;

        for device in &devices {
            statement
                .execute(params![
                    device.ip.as_str(),
                    device.label.as_str(),
                    device.category.as_str(),
                    device.model.as_deref(),
                    device.location.as_deref(),
                    device.serial.as_deref(),
                    device.note.as_deref(),
                    device.previous_ip.as_deref(),
                ])
                .map_err(|error| error.to_string())?;
        }
    }

    transaction.commit().map_err(|error| error.to_string())
}
