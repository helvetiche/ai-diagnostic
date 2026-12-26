use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const MAX_SESSION_MINUTES: u32 = 60;
const MAX_UPLOAD_BYTES: u64 = 512 * 1024 * 1024;
const MAX_SESSION_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const FIREWALL_RULE: &str = "Loupe AI File Transfer";

#[derive(Default)]
pub struct TransferState {
    session: Mutex<Option<Session>>,
}

struct Session {
    url: String,
    expires_at_ms: Arc<AtomicU64>,
    minutes: u32,
    device_ip: String,
    device_label: String,
    blocked: Arc<Mutex<Option<String>>>,
    inbox: PathBuf,
    outbox: PathBuf,
    firewall_warning: Option<String>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Session {
    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);

        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferFile {
    name: String,
    size: u64,
    modified_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferSnapshot {
    active: bool,
    url: Option<String>,
    expires_at_ms: Option<u64>,
    minutes: Option<u32>,
    device_ip: Option<String>,
    device_label: Option<String>,
    blocked_ip: Option<String>,
    inbox_dir: Option<String>,
    outbox_dir: Option<String>,
    firewall_warning: Option<String>,
    inbox: Vec<TransferFile>,
    outbox: Vec<TransferFile>,
}

impl TransferSnapshot {
    fn inactive() -> Self {
        Self {
            active: false,
            url: None,
            expires_at_ms: None,
            minutes: None,
            device_ip: None,
            device_label: None,
            blocked_ip: None,
            inbox_dir: None,
            outbox_dir: None,
            firewall_warning: None,
            inbox: Vec::new(),
            outbox: Vec::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddFilesResult {
    added: usize,
    failed: Vec<String>,
}

struct ServerConfig {
    token: String,
    allowed_ip: Ipv4Addr,
    blocked: Arc<Mutex<Option<String>>>,
    inbox: PathBuf,
    outbox: PathBuf,
    expires_at_ms: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    received: Arc<AtomicU64>,
}

#[tauri::command]
pub async fn start_file_transfer(
    app: AppHandle,
    device_ip: String,
    device_label: String,
    minutes: u32,
) -> Result<TransferSnapshot, String> {
    blocking("File transfer start", move || {
        start(&app, device_ip, device_label, minutes)
    })
    .await
}

#[tauri::command]
pub async fn stop_file_transfer(app: AppHandle) -> Result<(), String> {
    blocking("File transfer stop", move || stop(&app)).await
}

#[tauri::command]
pub async fn set_file_transfer_minutes(
    app: AppHandle,
    minutes: u32,
) -> Result<TransferSnapshot, String> {
    blocking("File transfer duration", move || {
        set_minutes(&app, minutes)
    })
    .await
}

#[tauri::command]
pub async fn transfer_snapshot(app: AppHandle) -> Result<TransferSnapshot, String> {
    blocking("File transfer snapshot", move || snapshot(&app)).await
}

#[tauri::command]
pub async fn add_transfer_files(
    app: AppHandle,
    files: Vec<String>,
) -> Result<AddFilesResult, String> {
    blocking("Adding transfer files", move || add_files(&app, files)).await
}

#[tauri::command]
pub async fn open_transfer_folder(app: AppHandle, kind: String) -> Result<(), String> {
    blocking("Opening the transfer folder", move || open_folder(&app, &kind)).await
}

async fn blocking<T: Send + 'static>(
    label: &'static str,
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| format!("{label} failed: {error}"))?
}

fn start(
    app: &AppHandle,
    device_ip: String,
    device_label: String,
    minutes: u32,
) -> Result<TransferSnapshot, String> {
    let allowed_ip = device_ip
        .trim()
        .parse::<Ipv4Addr>()
        .map_err(|_| format!("{device_ip} is not a valid IPv4 address"))?;
    let device_label = device_label.trim();
    let device_label = if device_label.is_empty() {
        "phone".to_string()
    } else {
        device_label.chars().take(80).collect()
    };
    let minutes = minutes.clamp(1, MAX_SESSION_MINUTES);

    let state = app.state::<TransferState>();
    let mut guard = state
        .session
        .lock()
        .map_err(|_| "The file transfer session is unavailable.".to_string())?;

    if let Some(mut previous) = guard.take() {
        previous.shutdown();
    }

    let ip = primary_ip().ok_or_else(|| {
        "No local network address was found. Connect this PC to Wi-Fi or Ethernet and try again."
            .to_string()
    })?;
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let root = session_root(app, &token)?;
    let inbox = root.join("inbox");
    let outbox = root.join("outbox");

    fs::create_dir_all(&inbox)
        .map_err(|error| format!("Cannot create the inbox folder: {error}"))?;
    fs::create_dir_all(&outbox)
        .map_err(|error| format!("Cannot create the outbox folder: {error}"))?;

    let listener = TcpListener::bind(("0.0.0.0", 0))
        .map_err(|error| format!("Cannot open a local transfer port: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Cannot read the transfer port: {error}"))?
        .port();
    let url = format!("http://{ip}:{port}/s/{token}/");
    let expires_at_ms = Arc::new(AtomicU64::new(now_ms() + u64::from(minutes) * 60 * 1000));
    let stop = Arc::new(AtomicBool::new(false));
    let blocked = Arc::new(Mutex::new(None));
    let firewall_warning = add_firewall_rule(port, allowed_ip).err();

    let config = Arc::new(ServerConfig {
        token,
        allowed_ip,
        blocked: blocked.clone(),
        inbox: inbox.clone(),
        outbox: outbox.clone(),
        expires_at_ms: expires_at_ms.clone(),
        stop: stop.clone(),
        received: Arc::new(AtomicU64::new(0)),
    });

    let handle = match thread::Builder::new()
        .name("loupe-ai-file-transfer".to_string())
        .spawn(move || serve(listener, config))
    {
        Ok(handle) => handle,
        Err(error) => {
            remove_firewall_rule();
            return Err(format!("Cannot start the file transfer server: {error}"));
        }
    };

    let device_ip_text = allowed_ip.to_string();

    *guard = Some(Session {
        url: url.clone(),
        expires_at_ms: expires_at_ms.clone(),
        minutes,
        device_ip: device_ip_text.clone(),
        device_label: device_label.clone(),
        blocked,
        inbox: inbox.clone(),
        outbox: outbox.clone(),
        firewall_warning: firewall_warning.clone(),
        stop,
        handle: Some(handle),
    });

    Ok(TransferSnapshot {
        active: true,
        url: Some(url),
        expires_at_ms: Some(expires_at_ms.load(Ordering::SeqCst)),
        minutes: Some(minutes),
        device_ip: Some(device_ip_text),
        device_label: Some(device_label),
        blocked_ip: None,
        inbox_dir: Some(inbox.to_string_lossy().into_owned()),
        outbox_dir: Some(outbox.to_string_lossy().into_owned()),
        firewall_warning,
        inbox: list_files(&inbox),
        outbox: list_files(&outbox),
    })
}

fn stop(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<TransferState>();
    let mut guard = state
        .session
        .lock()
        .map_err(|_| "The file transfer session is unavailable.".to_string())?;

    if let Some(mut session) = guard.take() {
        session.shutdown();
    }

    Ok(())
}

fn set_minutes(app: &AppHandle, minutes: u32) -> Result<TransferSnapshot, String> {
    let minutes = minutes.clamp(1, MAX_SESSION_MINUTES);
    let state = app.state::<TransferState>();

    {
        let mut guard = state
            .session
            .lock()
            .map_err(|_| "The file transfer session is unavailable.".to_string())?;
        let Some(session) = guard.as_mut() else {
            return Err("No file transfer session is running.".to_string());
        };

        if now_ms() >= session.expires_at_ms.load(Ordering::SeqCst) {
            return Err("The file transfer session has ended.".to_string());
        }

        session.minutes = minutes;
        session
            .expires_at_ms
            .store(now_ms() + u64::from(minutes) * 60 * 1000, Ordering::SeqCst);
    }

    snapshot(app)
}

fn snapshot(app: &AppHandle) -> Result<TransferSnapshot, String> {
    let state = app.state::<TransferState>();
    let mut guard = state
        .session
        .lock()
        .map_err(|_| "The file transfer session is unavailable.".to_string())?;

    let expired = guard
        .as_ref()
        .is_some_and(|session| now_ms() >= session.expires_at_ms.load(Ordering::SeqCst));

    if expired {
        if let Some(mut session) = guard.take() {
            session.shutdown();
        }
    }

    let Some(session) = guard.as_ref() else {
        return Ok(TransferSnapshot::inactive());
    };

    let blocked_ip = session.blocked.lock().ok().and_then(|blocked| blocked.clone());

    Ok(TransferSnapshot {
        active: true,
        url: Some(session.url.clone()),
        expires_at_ms: Some(session.expires_at_ms.load(Ordering::SeqCst)),
        minutes: Some(session.minutes),
        device_ip: Some(session.device_ip.clone()),
        device_label: Some(session.device_label.clone()),
        blocked_ip,
        inbox_dir: Some(session.inbox.to_string_lossy().into_owned()),
        outbox_dir: Some(session.outbox.to_string_lossy().into_owned()),
        firewall_warning: session.firewall_warning.clone(),
        inbox: list_files(&session.inbox),
        outbox: list_files(&session.outbox),
    })
}

fn add_files(app: &AppHandle, files: Vec<String>) -> Result<AddFilesResult, String> {
    let state = app.state::<TransferState>();
    let (outbox, expires_at_ms) = {
        let guard = state
            .session
            .lock()
            .map_err(|_| "The file transfer session is unavailable.".to_string())?;
        let Some(session) = guard.as_ref() else {
            return Err("No file transfer session is running.".to_string());
        };

        (
            session.outbox.clone(),
            session.expires_at_ms.load(Ordering::SeqCst),
        )
    };

    if now_ms() >= expires_at_ms {
        return Err("The file transfer session has ended.".to_string());
    }

    let mut added = 0;
    let mut failed = Vec::new();

    for path in files {
        let source = PathBuf::from(&path);
        let Some(name) = source
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
        else {
            failed.push(format!("{path}: no file name"));
            continue;
        };

        if !source.is_file() {
            failed.push(format!("{name}: not a file"));
            continue;
        }

        match copy_into_place(&source, &outbox, &name) {
            Ok(_) => added += 1,
            Err(error) => failed.push(format!("{name}: {error}")),
        }
    }

    Ok(AddFilesResult { added, failed })
}

fn open_folder(app: &AppHandle, kind: &str) -> Result<(), String> {
    let path = if kind == "root" {
        transfer_base(app)?
    } else {
        let state = app.state::<TransferState>();
        let guard = state
            .session
            .lock()
            .map_err(|_| "The file transfer session is unavailable.".to_string())?;
        let Some(session) = guard.as_ref() else {
            return Err("No file transfer session is running.".to_string());
        };

        match kind {
            "inbox" => session.inbox.clone(),
            "outbox" => session.outbox.clone(),
            _ => return Err("Unknown transfer folder.".to_string()),
        }
    };

    Command::new("explorer.exe")
        .arg(&path)
        .spawn()
        .map_err(|error| format!("Cannot open the folder: {error}"))?;

    Ok(())
}

fn transfer_base(app: &AppHandle) -> Result<PathBuf, String> {
    let base = if let Some(home) = std::env::var("USERPROFILE").ok() {
        Path::new(&home)
            .join("Documents")
            .join("Loupe AI")
            .join("Transfer")
    } else {
        app.path()
            .app_data_dir()
            .map_err(|error| format!("Cannot find the app data directory: {error}"))?
            .join("Transfer")
    };

    fs::create_dir_all(&base)
        .map_err(|error| format!("Cannot create the transfer folder: {error}"))?;

    Ok(base)
}

fn session_root(app: &AppHandle, token: &str) -> Result<PathBuf, String> {
    let root = transfer_base(app)?.join(format!("session-{}-{}", now_ms(), &token[..8]));
    fs::create_dir_all(&root)
        .map_err(|error| format!("Cannot create the transfer session folder: {error}"))?;

    Ok(root)
}

fn primary_ip() -> Option<Ipv4Addr> {
    crate::connection::primary_lan_ip().or_else(|| {
        let socket = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
        socket.connect(("192.0.2.1", 9)).ok()?;

        match socket.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local() => Some(ip),
            _ => None,
        }
    })
}

fn list_files(directory: &Path) -> Vec<TransferFile> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };

    let mut files: Vec<TransferFile> = entries
        .flatten()
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            if !metadata.is_file() {
                return None;
            }

            let name = entry.file_name().to_string_lossy().into_owned();

            if is_partial(&name) {
                return None;
            }

            Some(TransferFile {
                name,
                size: metadata.len(),
                modified_ms: metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|duration| duration.as_millis() as u64)
                    .unwrap_or(0),
            })
        })
        .collect();

    files.sort_by(|left, right| {
        right
            .modified_ms
            .cmp(&left.modified_ms)
            .then_with(|| left.name.cmp(&right.name))
    });

    files
}

fn unique_path(directory: &Path, name: &str) -> PathBuf {
    let first = directory.join(name);

    if !first.exists() {
        return first;
    }

    (2..10_000)
        .map(|index| directory.join(with_suffix(name, index)))
        .find(|candidate| !candidate.exists())
        .unwrap_or_else(|| directory.join(with_suffix(name, u32::MAX)))
}

fn is_partial(name: &str) -> bool {
    name.starts_with(".loupe-ai-") && name.ends_with(".part")
}

fn copy_into_place(source: &Path, directory: &Path, name: &str) -> io::Result<PathBuf> {
    let temporary = directory.join(format!(".loupe-ai-{}.part", Uuid::new_v4().simple()));

    if let Err(error) = fs::copy(source, &temporary) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }

    match move_into_place(&temporary, directory, name) {
        Ok(path) => Ok(path),
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(error)
        }
    }
}

fn move_into_place(temporary: &Path, directory: &Path, name: &str) -> io::Result<PathBuf> {
    for _ in 0..10_000 {
        let target = unique_path(directory, name);

        match fs::rename(temporary, &target) {
            Ok(()) => return Ok(target),
            Err(_) if target.exists() => continue,
            Err(error) => return Err(error),
        }
    }

    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "too many files with the same name",
    ))
}

fn with_suffix(name: &str, index: u32) -> String {
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());

    match path.extension() {
        Some(extension) => format!("{stem} ({index}).{}", extension.to_string_lossy()),
        None => format!("{stem} ({index})"),
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn add_firewall_rule(port: u16, allowed_ip: Ipv4Addr) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|error| format!("Cannot find the app path: {error}"))?
        .to_string_lossy()
        .into_owned();
    let port = port.to_string();
    let allowed_ip = allowed_ip.to_string();

    let script = r#"
$ErrorActionPreference = 'Stop'
Get-NetFirewallRule -DisplayName $env:LOUPE_AI_RULE -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $env:LOUPE_AI_RULE -Direction Inbound -Action Allow -Protocol TCP -LocalPort ([int]$env:LOUPE_AI_PORT) -Program $env:LOUPE_AI_EXE -RemoteAddress $env:LOUPE_AI_DEVICE_IP -Profile Any | Out-Null
"#;

    crate::logs::run_powershell_with_env(
        script,
        &[
            ("LOUPE_AI_RULE", FIREWALL_RULE),
            ("LOUPE_AI_PORT", port.as_str()),
            ("LOUPE_AI_EXE", exe.as_str()),
            ("LOUPE_AI_DEVICE_IP", allowed_ip.as_str()),
        ],
    )
    .map(|_| ())
}

fn remove_firewall_rule() {
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
Get-NetFirewallRule -DisplayName $env:LOUPE_AI_RULE -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
"#;

    let _ = crate::logs::run_powershell_with_env(script, &[("LOUPE_AI_RULE", FIREWALL_RULE)]);
}

fn serve(listener: TcpListener, config: Arc<ServerConfig>) {
    if listener.set_nonblocking(true).is_err() {
        remove_firewall_rule();
        return;
    }

    while !config.stop.load(Ordering::SeqCst) {
        if now_ms() >= config.expires_at_ms.load(Ordering::SeqCst) {
            break;
        }

        match listener.accept() {
            Ok((stream, peer)) => {
                if peer.ip() != IpAddr::V4(config.allowed_ip) {
                    if let Ok(mut blocked) = config.blocked.lock() {
                        *blocked = Some(peer.ip().to_string());
                    }

                    drop(stream);
                    continue;
                }

                if let Ok(mut blocked) = config.blocked.lock() {
                    *blocked = None;
                }

                let config = Arc::clone(&config);
                let _ = thread::spawn(move || {
                    let _ = handle_connection(stream, &config);
                });
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(60));
            }
            Err(_) => break,
        }
    }

    remove_firewall_rule();
}

struct Request {
    method: String,
    path: String,
    query: String,
    headers: HashMap<String, String>,
    body_prefix: Vec<u8>,
}

fn handle_connection(mut stream: TcpStream, config: &ServerConfig) -> io::Result<()> {
    // On Windows, an accepted socket inherits the listener's non-blocking mode.
    // The listener must stay non-blocking for shutdown, but each connection has
    // to block or reads and writes return WouldBlock mid-transfer.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(120)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(120)));

    let Some(request) = read_request(&mut stream)? else {
        return Ok(());
    };

    if now_ms() >= config.expires_at_ms.load(Ordering::SeqCst) {
        return respond_text(&mut stream, "410 Gone", "This transfer session has ended.");
    }

    let segments: Vec<&str> = request.path.trim_start_matches('/').split('/').collect();

    if segments.first().copied() != Some("s")
        || segments.get(1).copied() != Some(config.token.as_str())
    {
        return respond_text(&mut stream, "404 Not Found", "Not found.");
    }

    match (segments.get(2).copied(), request.method.as_str()) {
        (None, "GET" | "HEAD") => {
            let location = format!("/s/{}/", config.token);
            respond_redirect(&mut stream, &location)
        }
        (Some(""), "GET" | "HEAD") if segments.len() == 3 => {
            let page = page_html(config);
            respond(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                page.as_bytes(),
                &[(
                    "Content-Security-Policy",
                    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                )],
                request.method == "HEAD",
            )
        }
        (Some("api"), "GET") if segments.len() == 4 && segments.get(3).copied() == Some("files") => {
            let body = json!({
                "files": list_files(&config.outbox),
                "expiresAtMs": config.expires_at_ms.load(Ordering::SeqCst),
            });

            respond_json(&mut stream, "200 OK", &body)
        }
        (Some("files"), "GET" | "HEAD") if segments.len() == 4 => serve_file(
            &mut stream,
            config,
            segments[3],
            request.headers.get("range").map(String::as_str),
            request.method == "HEAD",
        ),
        (Some("upload"), "POST") if segments.len() == 3 => {
            receive_upload(&mut stream, config, &request)
        }
        (Some("api" | "files" | "upload" | ""), _) => {
            respond_text(&mut stream, "405 Method Not Allowed", "Method not allowed.")
        }
        _ => respond_text(&mut stream, "404 Not Found", "Not found."),
    }
}

fn read_request(stream: &mut TcpStream) -> io::Result<Option<Request>> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];

    loop {
        let read = stream.read(&mut chunk)?;

        if read == 0 {
            return Ok(None);
        }

        buffer.extend_from_slice(&chunk[..read]);

        if let Some(index) = find_bytes(&buffer, b"\r\n\r\n") {
            if index > MAX_HEADER_BYTES {
                respond_text(
                    stream,
                    "431 Request Header Fields Too Large",
                    "Request headers are too large.",
                )?;
                return Ok(None);
            }

            let header_end = index + 4;
            let Ok(text) = std::str::from_utf8(&buffer[..index]) else {
                respond_text(stream, "400 Bad Request", "Malformed request.")?;
                return Ok(None);
            };
            let mut lines = text.split("\r\n");
            let Some(request_line) = lines.next() else {
                respond_text(stream, "400 Bad Request", "Malformed request.")?;
                return Ok(None);
            };
            let mut parts = request_line.split_whitespace();
            let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
                respond_text(stream, "400 Bad Request", "Malformed request.")?;
                return Ok(None);
            };

            let mut headers = HashMap::new();

            for line in lines {
                let Some((key, value)) = line.split_once(':') else {
                    continue;
                };
                headers.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
            }

            if headers
                .get("expect")
                .is_some_and(|value| value.to_ascii_lowercase().contains("100-continue"))
            {
                stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n")?;
            }

            let (path, query) = target.split_once('?').unwrap_or((target, ""));

            return Ok(Some(Request {
                method: method.to_string(),
                path: path.to_string(),
                query: query.to_string(),
                headers,
                body_prefix: buffer[header_end..].to_vec(),
            }));
        }

        if buffer.len() > MAX_HEADER_BYTES {
            respond_text(
                stream,
                "431 Request Header Fields Too Large",
                "Request headers are too large.",
            )?;
            return Ok(None);
        }
    }
}

fn serve_file(
    stream: &mut TcpStream,
    config: &ServerConfig,
    raw_name: &str,
    range_header: Option<&str>,
    head_only: bool,
) -> io::Result<()> {
    let name = percent_decode(raw_name, false);

    if name.is_empty() || name.contains('\\') || name.contains('/') {
        return respond_text(stream, "404 Not Found", "Not found.");
    }

    let Some(path) = find_exact_file(&config.outbox, &name) else {
        return respond_text(stream, "404 Not Found", "Not found.");
    };

    let metadata = fs::metadata(&path)?;
    let mut file = File::open(&path)?;
    let length = metadata.len();
    let disposition = content_disposition(&name);

    if let Some((start, end)) = range_header.and_then(|value| parse_range(value, length)) {
        let content_length = end - start + 1;
        file.seek(SeekFrom::Start(start))?;

        let header = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nContent-Length: {content_length}\r\nContent-Range: bytes {start}-{end}/{length}\r\nAccept-Ranges: bytes\r\nContent-Disposition: {disposition}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\r\n",
        );

        stream.write_all(header.as_bytes())?;

        if !head_only {
            let mut reader = (&mut file).take(content_length);
            io::copy(&mut reader, &mut *stream)?;
        }

        return stream.flush();
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\nContent-Disposition: {disposition}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\r\n",
    );

    stream.write_all(header.as_bytes())?;

    if !head_only {
        io::copy(&mut file, &mut *stream)?;
    }

    stream.flush()
}

/// Parses a single `bytes=start-end`, `bytes=start-`, or `bytes=-suffix`
/// range. Multiple ranges are ignored, which makes the client fall back to a
/// full download.
fn parse_range(value: &str, length: u64) -> Option<(u64, u64)> {
    if length == 0 {
        return None;
    }

    let range = value.trim().strip_prefix("bytes=")?;

    if range.contains(',') {
        return None;
    }

    let (start, end) = range.split_once('-')?;

    if start.trim().is_empty() {
        let suffix: u64 = end.trim().parse().ok()?;

        if suffix == 0 {
            return None;
        }

        return Some((length.saturating_sub(suffix), length - 1));
    }

    let start: u64 = start.trim().parse().ok()?;

    if start >= length {
        return None;
    }

    let end = if end.trim().is_empty() {
        length - 1
    } else {
        end.trim().parse::<u64>().ok()?.min(length - 1)
    };

    (end >= start).then_some((start, end))
}

fn content_disposition(name: &str) -> String {
    format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii_file_name(name),
        percent_encode(name),
    )
}

fn receive_upload(
    stream: &mut TcpStream,
    config: &ServerConfig,
    request: &Request,
) -> io::Result<()> {
    if request.headers.contains_key("transfer-encoding") {
        return respond_text(
            stream,
            "411 Length Required",
            "Send the file with a Content-Length.",
        );
    }

    let Some(raw_length) = request.headers.get("content-length") else {
        return respond_text(stream, "411 Length Required", "The upload has no length.");
    };
    let Ok(length) = raw_length.parse::<u64>() else {
        return respond_text(stream, "400 Bad Request", "The upload length is not valid.");
    };

    if length > MAX_UPLOAD_BYTES {
        return respond_text(
            stream,
            "413 Payload Too Large",
            "The file is larger than 512 MB.",
        );
    }

    let total = config.received.fetch_add(length, Ordering::SeqCst) + length;

    if total > MAX_SESSION_UPLOAD_BYTES {
        config.received.fetch_sub(length, Ordering::SeqCst);
        return respond_text(
            stream,
            "413 Payload Too Large",
            "This session has reached its 2 GB upload limit.",
        );
    }

    let Some(raw_name) = query_param(&request.query, "name") else {
        config.received.fetch_sub(length, Ordering::SeqCst);
        return respond_text(stream, "400 Bad Request", "The upload has no file name.");
    };
    let Some(name) = sanitize_upload_name(&raw_name) else {
        config.received.fetch_sub(length, Ordering::SeqCst);
        return respond_text(stream, "400 Bad Request", "The file name is not valid.");
    };

    let temporary = config
        .inbox
        .join(format!(".loupe-ai-{}.part", Uuid::new_v4().simple()));
    let mut file = match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
    {
        Ok(file) => file,
        Err(_) => {
            config.received.fetch_sub(length, Ordering::SeqCst);
            return respond_text(stream, "500 Internal Server Error", "Cannot save the file.");
        }
    };

    if let Err(error) = write_body(&mut *stream, &request.body_prefix, length, &mut file) {
        drop(file);
        let _ = fs::remove_file(&temporary);
        config.received.fetch_sub(length, Ordering::SeqCst);
        return respond_text(
            stream,
            "400 Bad Request",
            &format!("The upload did not finish: {error}"),
        );
    }

    if let Err(error) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&temporary);
        config.received.fetch_sub(length, Ordering::SeqCst);
        return respond_text(
            stream,
            "500 Internal Server Error",
            &format!("Cannot save the file: {error}"),
        );
    }

    drop(file);

    let path = match move_into_place(&temporary, &config.inbox, &name) {
        Ok(path) => path,
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            config.received.fetch_sub(length, Ordering::SeqCst);
            return respond_text(
                stream,
                "500 Internal Server Error",
                &format!("Cannot save the file: {error}"),
            );
        }
    };

    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or(name);

    respond_json(
        stream,
        "201 Created",
        &json!({ "name": name, "size": length }),
    )
}

fn write_body(
    stream: &mut TcpStream,
    prefix: &[u8],
    length: u64,
    file: &mut File,
) -> io::Result<()> {
    let prefix_length = (prefix.len() as u64).min(length);
    file.write_all(&prefix[..prefix_length as usize])?;

    let mut written = prefix_length;
    let mut buffer = [0u8; 64 * 1024];

    while written < length {
        let remaining = (length - written) as usize;
        let wanted = buffer.len().min(remaining);
        let read = stream.read(&mut buffer[..wanted])?;

        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "the phone stopped sending",
            ));
        }

        file.write_all(&buffer[..read])?;
        written += read as u64;
    }

    Ok(())
}

fn find_exact_file(directory: &Path, name: &str) -> Option<PathBuf> {
    fs::read_dir(directory)
        .ok()?
        .flatten()
        .find(|entry| {
            let file_name = entry.file_name().to_string_lossy().into_owned();
            file_name.as_str() == name && !is_partial(&file_name)
        })
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
}

fn sanitize_upload_name(raw: &str) -> Option<String> {
    let base = Path::new(raw.trim()).file_name()?.to_string_lossy();
    let mut cleaned: String = base
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect();

    cleaned = cleaned
        .trim()
        .trim_end_matches(|character| character == '.' || character == ' ')
        .to_string();
    cleaned = cleaned.chars().take(120).collect();
    cleaned = cleaned
        .trim_end_matches(|character| character == '.' || character == ' ')
        .to_string();

    if cleaned.is_empty() || is_partial(&cleaned) {
        return None;
    }

    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let stem = Path::new(&cleaned)
        .file_stem()
        .map(|value| value.to_string_lossy().to_ascii_uppercase())
        .unwrap_or_default();

    if RESERVED.contains(&stem.as_str()) {
        cleaned.insert(0, '_');
    }

    Some(cleaned)
}

fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (name, value) = pair.split_once('=')?;
        (name == key).then(|| percent_decode(value, true))
    })
}

fn percent_decode(value: &str, plus_as_space: bool) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        let byte = bytes[index];

        if byte == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                output.push(high * 16 + low);
                index += 3;
                continue;
            }
        }

        if plus_as_space && byte == b'+' {
            output.push(b' ');
        } else {
            output.push(byte);
        }

        index += 1;
    }

    String::from_utf8_lossy(&output).into_owned()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_encode(value: &str) -> String {
    let mut output = String::new();

    for &byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            output.push(byte as char);
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
    }

    output
}

fn ascii_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|character| {
            if character.is_ascii_graphic() && character != '"' && character != '\\' {
                character
            } else {
                '_'
            }
        })
        .collect();

    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    }
}

fn page_html(config: &ServerConfig) -> String {
    let host = std::env::var("COMPUTERNAME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "this PC".to_string());
    let remaining = config
        .expires_at_ms
        .load(Ordering::SeqCst)
        .saturating_sub(now_ms());

    PAGE
        .replace("__HOST__", &html_escape(&host))
        .replace("__REMAINING__", &remaining.to_string())
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn respond_text(stream: &mut TcpStream, status: &str, body: &str) -> io::Result<()> {
    respond(
        stream,
        status,
        "text/plain; charset=utf-8",
        body.as_bytes(),
        &[],
        false,
    )
}

fn respond_json(
    stream: &mut TcpStream,
    status: &str,
    value: &serde_json::Value,
) -> io::Result<()> {
    let body = value.to_string();
    respond(
        stream,
        status,
        "application/json; charset=utf-8",
        body.as_bytes(),
        &[],
        false,
    )
}

fn respond_redirect(stream: &mut TcpStream, location: &str) -> io::Result<()> {
    respond(
        stream,
        "302 Found",
        "text/plain; charset=utf-8",
        b"Redirecting.",
        &[("Location", location)],
        false,
    )
}

fn respond(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &[(&str, &str)],
    head_only: bool,
) -> io::Result<()> {
    let mut response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n",
        body.len()
    );

    for (name, value) in extra_headers {
        response.push_str(name);
        response.push_str(": ");
        response.push_str(value);
        response.push_str("\r\n");
    }

    response.push_str("\r\n");
    stream.write_all(response.as_bytes())?;

    if !head_only {
        stream.write_all(body)?;
    }

    stream.flush()
}

const PAGE: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Loupe AI transfer</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7f9;
    --surface: #ffffff;
    --line: #e4e7eb;
    --fg: #15181d;
    --muted: #5b6572;
    --accent: #3f6284;
    --button: #3f6284;
    --success: #2c6b4b;
    --critical: #8f3b34;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0e1114;
      --surface: #15191e;
      --line: #262b33;
      --fg: #e9ecf0;
      --muted: #98a1ad;
      --accent: #8fb2d4;
      --button: #3f6284;
      --success: #7cba97;
      --critical: #e39289;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  main { width: min(100%, 560px); margin: 0 auto; padding: 22px 16px 48px; display: flex; flex-direction: column; gap: 14px; }
  header { display: flex; flex-direction: column; gap: 2px; padding: 2px 2px 4px; }
  .eyebrow { margin: 0; font-size: 10px; font-weight: 600; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); }
  h1 { margin: 0; font-size: 24px; line-height: 32px; font-weight: 500; letter-spacing: -.02em; }
  .meta { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
  .meta strong { color: var(--fg); font-weight: 600; }
  .card { background: var(--surface); border: 1px solid var(--line); padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  h2 { margin: 0; font-size: 13px; line-height: 18px; font-weight: 600; }
  .hint { margin: 0; font-size: 11px; line-height: 17px; color: var(--muted); }
  .pick {
    display: flex; align-items: center; justify-content: center;
    min-height: 46px; padding: 10px 14px;
    background: var(--button); color: #f7fafc;
    font-size: 13px; font-weight: 600; cursor: pointer;
  }
  .pick:active { transform: translateY(1px); }
  .pick input { position: absolute; width: 1px; height: 1px; opacity: 0; }
  .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .list li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid var(--line); }
  .list li:first-child { border-top: 0; padding-top: 0; }
  .list li:last-child { padding-bottom: 0; }
  .list a { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--accent); text-decoration: none; font-size: 12px; }
  .list a:active { text-decoration: underline; }
  .size { flex-shrink: 0; font: 10px/1.4 "Cascadia Mono", "Segoe UI Mono", Consolas, monospace; color: var(--muted); }
  .empty { color: var(--muted); font-size: 11px; }
  .upload { display: grid; grid-template-columns: minmax(0, 1fr) 94px; gap: 6px 10px; align-items: center; padding: 8px 0; border-top: 1px solid var(--line); }
  .upload:first-child { border-top: 0; padding-top: 0; }
  .upload span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
  .upload .size { grid-column: 2; grid-row: 1; text-align: right; }
  progress { grid-column: 1 / -1; width: 100%; height: 4px; appearance: none; border: 0; background: var(--line); }
  progress::-webkit-progress-bar { background: var(--line); }
  progress::-webkit-progress-value { background: var(--success); }
  progress::-moz-progress-bar { background: var(--success); }
  .note { margin: 0; padding: 0 2px; font-size: 11px; line-height: 17px; color: var(--muted); min-height: 17px; }
  .note.error { color: var(--critical); }
  button.link { border: 0; background: transparent; color: var(--accent); font: inherit; font-size: 11px; padding: 2px; cursor: pointer; }
</style>
</head>
<body>
<main>
  <header>
    <p class="eyebrow">Loupe AI</p>
    <h1>File transfer</h1>
    <p class="meta">Connected to <strong>__HOST__</strong> · ends in <span id="countdown">--:--</span></p>
  </header>

  <section class="card">
    <h2>Send to PC</h2>
    <p class="hint">Files are saved in the session folder on the PC. Nothing leaves the local network.</p>
    <label class="pick">
      Choose files
      <input id="file" type="file" multiple>
    </label>
    <div id="uploads" class="list"></div>
  </section>

  <section class="card">
    <div class="row">
      <h2>From PC</h2>
      <button id="refresh" class="link" type="button">Refresh</button>
    </div>
    <ul id="files" class="list"><li class="empty">No files shared yet.</li></ul>
  </section>

  <p id="status" class="note"></p>
</main>

<script>
(() => {
  let expires = Date.now() + __REMAINING__;
  const countdown = document.getElementById("countdown");
  const filesEl = document.getElementById("files");
  const uploadsEl = document.getElementById("uploads");
  const input = document.getElementById("file");
  const statusEl = document.getElementById("status");
  const refresh = document.getElementById("refresh");
  let ended = false;
  let connectionError = false;

  function clock(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  }

  function size(bytes) {
    if (bytes < 1024) return bytes + " B";
    const units = ["KB", "MB", "GB"];
    let value = bytes / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return (value >= 10 ? Math.round(value) : value.toFixed(1)) + " " + units[index];
  }

  function setStatus(message, isError) {
    statusEl.textContent = message || "";
    statusEl.classList.toggle("error", Boolean(isError));
  }

  function end() {
    if (ended) return;
    ended = true;
    input.disabled = true;
    setStatus("This transfer session has ended.", true);
  }

  function tick() {
    const left = expires - Date.now();
    countdown.textContent = clock(left);
    if (left <= 0 && !ended) end();
  }

  async function loadFiles() {
    if (ended) return;
    try {
      const response = await fetch("api/files", { cache: "no-store" });
      if (response.status === 410) { end(); return; }
      if (!response.ok) throw new Error("list failed");
      if (connectionError) {
        connectionError = false;
        setStatus("");
      }
      const data = await response.json();
      if (typeof data.expiresAtMs === "number" && Math.abs(data.expiresAtMs - expires) > 1000) {
        expires = data.expiresAtMs;
        tick();
      }
      filesEl.replaceChildren();
      if (!data.files || data.files.length === 0) {
        const empty = document.createElement("li");
        empty.className = "empty";
        empty.textContent = "No files shared yet.";
        filesEl.append(empty);
        return;
      }
      for (const file of data.files) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = "files/" + encodeURIComponent(file.name);
        link.download = file.name;
        link.textContent = file.name;
        const meta = document.createElement("span");
        meta.className = "size";
        meta.textContent = size(file.size);
        item.append(link, meta);
        filesEl.append(item);
      }
    } catch {
      if (!ended) {
        connectionError = true;
        setStatus("Cannot reach the PC. Check that both devices are on the same Wi-Fi.", true);
      }
    }
  }

  function upload(file) {
    return new Promise((resolve) => {
      const row = document.createElement("div");
      row.className = "upload";
      const name = document.createElement("span");
      name.textContent = file.name;
      const bar = document.createElement("progress");
      bar.max = 100;
      bar.value = 0;
      const meta = document.createElement("span");
      meta.className = "size";
      meta.textContent = "Sending";
      row.append(name, bar, meta);
      uploadsEl.append(row);

      const xhr = new XMLHttpRequest();
      xhr.open("POST", "upload?name=" + encodeURIComponent(file.name));
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) bar.value = Math.round((event.loaded / event.total) * 100);
      };
      xhr.onload = () => {
        if (xhr.status === 201) {
          bar.value = 100;
          meta.textContent = "Sent";
          connectionError = false;
          setStatus("");
        } else if (xhr.status === 410) {
          meta.textContent = "Ended";
          end();
        } else {
          meta.textContent = "Failed";
          setStatus(xhr.responseText || "One file could not be sent.", true);
        }
        resolve();
      };
      xhr.onerror = () => {
        meta.textContent = "Failed";
        setStatus("Cannot reach the PC. Check that both devices are on the same Wi-Fi.", true);
        resolve();
      };
      xhr.send(file);
    });
  }

  input.addEventListener("change", async () => {
    const files = Array.from(input.files || []);
    if (files.length === 0) return;
    input.disabled = true;
    for (const file of files) await upload(file);
    input.value = "";
    if (!ended) input.disabled = false;
  });

  refresh.addEventListener("click", loadFiles);

  tick();
  setInterval(tick, 1000);
  loadFiles();
  setInterval(loadFiles, 3000);
})();
</script>
</body>
</html>
"#;
