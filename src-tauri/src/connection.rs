use std::collections::HashMap;
use std::io;
use std::mem::size_of;
use std::net::Ipv4Addr;

use serde::{Deserialize, Serialize};
use windows::Win32::NetworkManagement::IpHelper::{
    IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY,
};
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const PING_ATTEMPTS: u32 = 4;
const PING_TIMEOUT_MS: u32 = 1000;
const PING_PAYLOAD: [u8; 32] = [0x61; 32];

const PRINTERS_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Print\Printers";
const CONNECTIONS_KEY: &str = r"Printers\Connections";
const TCPIP_PORTS_KEY: &str =
    r"SYSTEM\CurrentControlSet\Control\Print\Monitors\Standard TCP/IP Port\Ports";
const TCPIP_INTERFACES_KEY: &str = r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces";
const NETWORK_ADAPTERS_KEY: &str =
    r"SYSTEM\CurrentControlSet\Control\Network\{4D36E972-E325-11CE-BFC1-08002BE10318}";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingReply {
    ip: String,
    reachable: bool,
    sent: u32,
    received: u32,
    loss_pct: u32,
    rtt_ms: Option<u32>,
    min_rtt_ms: Option<u32>,
    max_rtt_ms: Option<u32>,
    jitter_ms: Option<u32>,
    ttl: Option<u8>,
    status: String,
}

/// An installed printer queue that points at an IPv4 address.
///
/// `adapter_*` describes this PC's network adapter on the printer's subnet,
/// not the printer's own configuration. Whether the printer itself uses DHCP
/// is not visible from Windows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemPrinter {
    name: String,
    port: String,
    ip: String,
    adapter_ip: Option<String>,
    adapter_name: Option<String>,
    adapter_dhcp: Option<bool>,
}

/// A printer connection shared from a print server.
///
/// The print queue's port name carries the printer's own TCP/IP address, so
/// the printer can be pinged directly when the address is reported.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedPrinter {
    name: String,
    server: String,
    port: Option<String>,
    ip: Option<String>,
    driver: Option<String>,
    status: Option<String>,
    adapter_ip: Option<String>,
    adapter_name: Option<String>,
    adapter_dhcp: Option<bool>,
}

#[derive(Deserialize)]
struct PsPrinter {
    name: String,
    driver: Option<String>,
    port: Option<String>,
    status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterScan {
    tcp_ip: Vec<SystemPrinter>,
    shared: Vec<SharedPrinter>,
}

struct LocalAdapter {
    ip: Ipv4Addr,
    mask: Ipv4Addr,
    name: Option<String>,
    dhcp: bool,
    gateway: Option<Ipv4Addr>,
}

fn parse_ipv4(value: &str) -> Option<Ipv4Addr> {
    value.trim().parse().ok()
}

/// A short ICMP burst using the Windows IP Helper API.
///
/// Four echoes give packet loss, latency spread, and jitter instead of a single
/// round trip. `IcmpSendEcho` is blocking and can wait up to the timeout per
/// attempt, so the command pushes it to the blocking thread pool instead of
/// Tauri's main thread.
#[tauri::command]
pub async fn ping_host(ip: String) -> Result<PingReply, String> {
    tauri::async_runtime::spawn_blocking(move || ping(&ip))
        .await
        .map_err(|error| format!("Ping task failed: {error}"))?
}

fn ping(ip: &str) -> Result<PingReply, String> {
    let address = parse_ipv4(ip).ok_or_else(|| format!("{ip} is not a valid IPv4 address"))?;
    // The ICMP API wants the address in network byte order. On Windows
    // (little-endian) the native byte order of the octets is exactly that.
    let destination = u32::from_ne_bytes(address.octets());

    unsafe {
        let handle = IcmpCreateFile().map_err(|error| error.to_string())?;
        // u64 words keep the reply buffer 8-byte aligned for ICMP_ECHO_REPLY.
        let mut reply_buffer = [0u64; 32];
        let mut rtts: Vec<u32> = Vec::with_capacity(PING_ATTEMPTS as usize);
        let mut ttl: Option<u8> = None;
        let mut last_status: Option<String> = None;

        for _ in 0..PING_ATTEMPTS {
            let replies = IcmpSendEcho(
                handle,
                destination,
                PING_PAYLOAD.as_ptr().cast(),
                PING_PAYLOAD.len() as u16,
                None,
                reply_buffer.as_mut_ptr().cast(),
                (reply_buffer.len() * size_of::<u64>()) as u32,
                PING_TIMEOUT_MS,
            );

            if replies == 0 {
                last_status = Some(io::Error::last_os_error().to_string());
                continue;
            }

            let reply = &*(reply_buffer.as_ptr().cast::<ICMP_ECHO_REPLY>());

            if reply.Status == 0 {
                rtts.push(reply.RoundTripTime);
                ttl = Some(reply.Options.Ttl);
                last_status = Some("Replied".to_string());
            } else {
                last_status = Some(io::Error::from_raw_os_error(reply.Status as i32).to_string());
            }
        }

        let _ = IcmpCloseHandle(handle);

        let received = rtts.len() as u32;
        let reachable = received > 0;
        let rtt_ms = (received > 0).then(|| rtts.iter().sum::<u32>() / received);
        let min_rtt_ms = rtts.iter().min().copied();
        let max_rtt_ms = rtts.iter().max().copied();
        let jitter_ms = (received > 1).then(|| {
            let total: u32 = rtts
                .windows(2)
                .map(|pair| pair[0].abs_diff(pair[1]))
                .sum();
            total / (received - 1)
        });
        let loss_pct = (PING_ATTEMPTS - received) * 100 / PING_ATTEMPTS;
        let status = if reachable {
            format!("{received} of {PING_ATTEMPTS} replies")
        } else {
            last_status.unwrap_or_else(|| "No reply".to_string())
        };

        Ok(PingReply {
            ip: ip.to_string(),
            reachable,
            sent: PING_ATTEMPTS,
            received,
            loss_pct,
            rtt_ms,
            min_rtt_ms,
            max_rtt_ms,
            jitter_ms,
            ttl,
            status,
        })
    }
}

/// Lists installed printer queues that use an IPv4 TCP/IP port, plus shared
/// connections that have no local address.
///
/// The printer address comes from the port configuration (or the port name
/// itself). The DHCP flag comes from this PC's adapter on the same subnet.
#[tauri::command]
pub async fn list_printers() -> Result<PrinterScan, String> {
    tauri::async_runtime::spawn_blocking(discover_printers)
        .await
        .map_err(|error| format!("Printer scan failed: {error}"))?
}

fn discover_printers() -> Result<PrinterScan, String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let printers_key = hklm
        .open_subkey_with_flags(PRINTERS_KEY, KEY_READ)
        .map_err(|error| format!("Cannot read the installed printers: {error}"))?;

    let ports: HashMap<String, String> = hklm
        .open_subkey_with_flags(TCPIP_PORTS_KEY, KEY_READ)
        .map(|key| {
            key.enum_keys()
                .flatten()
                .filter_map(|name| {
                    let port = key.open_subkey(&name).ok()?;
                    let ip: String = port.get_value("IPAddress").ok()?;
                    Some((name, ip))
                })
                .collect()
        })
        .unwrap_or_default();

    let adapters = local_adapters();
    let mut printers = Vec::new();
    let mut shared = Vec::new();

    for name in printers_key.enum_keys().flatten() {
        let Ok(printer) = printers_key.open_subkey(&name) else {
            continue;
        };
        let port: String = printer.get_value("Port").unwrap_or_default();
        let address = ports
            .get(&port)
            .and_then(|raw| parse_ipv4(raw))
            .or_else(|| ip_from_port_name(&port));

        let Some(address) = address else {
            continue;
        };

        let adapter = best_adapter(&adapters, address);

        printers.push(SystemPrinter {
            name,
            port,
            ip: address.to_string(),
            adapter_ip: adapter.map(|adapter| adapter.ip.to_string()),
            adapter_name: adapter.and_then(|adapter| adapter.name.clone()),
            adapter_dhcp: adapter.map(|adapter| adapter.dhcp),
        });
    }

    if let Ok(connections) =
        RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(CONNECTIONS_KEY, KEY_READ)
    {
        let details = shared_printer_details();

        for key_name in connections.enum_keys().flatten() {
            let Ok(connection) = connections.open_subkey(&key_name) else {
                continue;
            };
            let share = key_name
                .rsplit(',')
                .next()
                .unwrap_or(key_name.as_str())
                .to_string();

            if share.is_empty() {
                continue;
            }

            let server: String = connection.get_value("Server").unwrap_or_default();
            let server = server.trim_start_matches('\\').to_string();
            let detail = details.get(&format!(r"\\{server}\{share}").to_lowercase());
            let port = detail
                .and_then(|detail| detail.port.clone())
                .filter(|port| !port.is_empty());
            let address = port
                .as_deref()
                .and_then(ipv4_from_port)
                .or_else(|| {
                    connection
                        .get_value::<String, _>("Port")
                        .ok()
                        .and_then(|port| ipv4_from_port(&port))
                })
                .or_else(|| ports.get(port.as_deref()?).and_then(|raw| parse_ipv4(raw)));
            let adapter = address.and_then(|address| best_adapter(&adapters, address));

            shared.push(SharedPrinter {
                name: share,
                server,
                port,
                ip: address.map(|address| address.to_string()),
                driver: detail.and_then(|detail| detail.driver.clone()),
                status: detail.and_then(|detail| detail.status.clone()),
                adapter_ip: adapter.map(|adapter| adapter.ip.to_string()),
                adapter_name: adapter.and_then(|adapter| adapter.name.clone()),
                adapter_dhcp: adapter.map(|adapter| adapter.dhcp),
            });
        }
    }

    printers.sort_by_key(|printer| {
        printer
            .ip
            .parse::<Ipv4Addr>()
            .map(u32::from)
            .unwrap_or(u32::MAX)
    });

    Ok(PrinterScan {
        tcp_ip: printers,
        shared,
    })
}

fn ip_from_port_name(port: &str) -> Option<Ipv4Addr> {
    parse_ipv4(port.strip_prefix("IP_").unwrap_or(port))
}

/// A print server port name is usually the printer address, sometimes with a
/// suffix such as `10.10.103.10_1`.
fn ipv4_from_port(port: &str) -> Option<Ipv4Addr> {
    let port = port.trim();

    parse_ipv4(port).or_else(|| parse_ipv4(port.split('_').next().unwrap_or(port)))
}

/// Driver, port, and status for shared connections, read once per sync.
///
/// The values come from the Windows print subsystem through `Get-Printer`.
/// No user text is interpolated into the fixed script.
fn shared_printer_details() -> HashMap<String, PsPrinter> {
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
@(Get-Printer | Where-Object { $_.Type -eq 'Connection' } | ForEach-Object {
  [ordered]@{ name = $_.Name; driver = $_.DriverName; port = $_.PortName; status = (@($_.PrinterStatus) -join ', ') }
}) | ConvertTo-Json -Depth 4 -Compress
"#;

    let Ok(output) = crate::logs::run_powershell(script) else {
        return HashMap::new();
    };

    let output = output.trim();

    if output.is_empty() || output == "null" {
        return HashMap::new();
    }

    let parsed: Vec<PsPrinter> = if output.starts_with('[') {
        serde_json::from_str(output).unwrap_or_default()
    } else {
        serde_json::from_str::<PsPrinter>(output)
            .map(|printer| vec![printer])
            .unwrap_or_default()
    };

    parsed
        .into_iter()
        .map(|printer| (printer.name.to_lowercase(), printer))
        .collect()
}

fn local_adapters() -> Vec<LocalAdapter> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(interfaces) = hklm.open_subkey_with_flags(TCPIP_INTERFACES_KEY, KEY_READ) else {
        return Vec::new();
    };

    let mut adapters = Vec::new();

    for guid in interfaces.enum_keys().flatten() {
        let Ok(interface) = interfaces.open_subkey(&guid) else {
            continue;
        };
        let Ok(enable_dhcp) = interface.get_value::<u32, _>("EnableDHCP") else {
            continue;
        };
        let dhcp = enable_dhcp != 0;

        let (address, mask) = if dhcp {
            (
                interface
                    .get_value::<String, _>("DhcpIPAddress")
                    .unwrap_or_default(),
                interface
                    .get_value::<String, _>("DhcpSubnetMask")
                    .unwrap_or_default(),
            )
        } else {
            let addresses = interface
                .get_value::<Vec<String>, _>("IPAddress")
                .unwrap_or_default();
            let masks = interface
                .get_value::<Vec<String>, _>("SubnetMask")
                .unwrap_or_default();
            (
                addresses.first().cloned().unwrap_or_default(),
                masks.first().cloned().unwrap_or_default(),
            )
        };

        let (Some(ip), Some(mask)) = (parse_ipv4(&address), parse_ipv4(&mask)) else {
            continue;
        };

        let gateway = if dhcp {
            interface
                .get_value::<Vec<String>, _>("DhcpDefaultGateway")
                .unwrap_or_default()
        } else {
            interface
                .get_value::<Vec<String>, _>("DefaultGateway")
                .unwrap_or_default()
        }
        .first()
        .and_then(|value| parse_ipv4(value));

        let name = hklm
            .open_subkey(format!(r"{NETWORK_ADAPTERS_KEY}\{guid}\Connection"))
            .ok()
            .and_then(|connection| connection.get_value::<String, _>("Name").ok());

        adapters.push(LocalAdapter {
            ip,
            mask,
            name,
            dhcp,
            gateway,
        });
    }

    adapters
}

/// The adapter most likely to face the local network: a private address with a
/// default gateway, preferring physical adapters and 192.168 over 10 over 172.
pub(crate) fn primary_lan_ip() -> Option<Ipv4Addr> {
    local_adapters()
        .into_iter()
        .filter(|adapter| adapter.ip.is_private() && !adapter.ip.is_loopback())
        .max_by_key(|adapter| {
            let gateway = u8::from(adapter.gateway.is_some());
            let virtual_name = adapter.name.as_deref().is_some_and(|name| {
                let name = name.to_ascii_lowercase();
                ["vethernet", "virtual", "vmware", "vbox", "hyper-v", "loopback"]
                    .iter()
                    .any(|marker| name.contains(marker))
            });
            let range = match adapter.ip.octets() {
                [192, 168, ..] => 3,
                [10, ..] => 2,
                _ => 1,
            };

            (gateway, u8::from(!virtual_name), range)
        })
        .map(|adapter| adapter.ip)
}

fn best_adapter(adapters: &[LocalAdapter], printer: Ipv4Addr) -> Option<&LocalAdapter> {
    adapters
        .iter()
        .filter(|adapter| {
            let mask = u32::from(adapter.mask);
            mask != 0 && (u32::from(printer) & mask) == (u32::from(adapter.ip) & mask)
        })
        .max_by_key(|adapter| u32::from(adapter.mask).count_ones())
}
