use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use regex::Regex;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as RustlsError, SignatureScheme};
use serde::Serialize;

const SNMP_PORT: u16 = 161;
const SNMP_TIMEOUT: Duration = Duration::from_millis(1_200);
const WEB_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_200);
const WEB_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_HTML_BYTES: u64 = 512 * 1024;
const MAX_SNMP_PACKET_BYTES: usize = 8 * 1024;

const SNMP_SYS_DESCR: &str = "1.3.6.1.2.1.1.1.0";
const SNMP_SYS_NAME: &str = "1.3.6.1.2.1.1.5.0";
const SNMP_HR_SYSTEM_UPTIME: &str = "1.3.6.1.2.1.25.1.1.0";
const SNMP_HR_DEVICE_DESCR: &str = "1.3.6.1.2.1.25.3.2.1.3.1";
const SNMP_HR_DEVICE_STATUS: &str = "1.3.6.1.2.1.25.3.2.1.5.1";
const SNMP_HR_PRINTER_STATUS: &str = "1.3.6.1.2.1.25.3.5.1.1.1";
const SNMP_HR_PRINTER_ERROR_STATE: &str = "1.3.6.1.2.1.25.3.5.1.2.1";
const SNMP_PRT_GENERAL_NAME: &str = "1.3.6.1.2.1.43.5.1.1.16.1";
const SNMP_PRT_GENERAL_SERIAL: &str = "1.3.6.1.2.1.43.5.1.1.17.1";
const SNMP_PRT_MARKER_UNIT: &str = "1.3.6.1.2.1.43.10.2.1.3.1.1";
const SNMP_PRT_MARKER_LIFE: &str = "1.3.6.1.2.1.43.10.2.1.4.1.1";
const SNMP_EPSON_MODEL: &str = "1.3.6.1.4.1.1248.1.2.2.1.1.1.2.1";
const SNMP_EPSON_SERIES: &str = "1.3.6.1.4.1.1248.1.2.2.1.1.1.3.1";
const SNMP_EPSON_SERIAL: &str = "1.3.6.1.4.1.1248.1.2.2.1.1.1.5.1";

const SNMP_MARKER_BASE: &str = "1.3.6.1.2.1.43.10.2.1";
const SNMP_SUPPLIES_BASE: &str = "1.3.6.1.2.1.43.11.1.1";
const SNMP_COLORANTS_BASE: &str = "1.3.6.1.2.1.43.12.1.1";
const SNMP_INPUT_BASE: &str = "1.3.6.1.2.1.43.8.2.1";
const SNMP_OUTPUT_BASE: &str = "1.3.6.1.2.1.43.9.2.1";
const SNMP_COVER_BASE: &str = "1.3.6.1.2.1.43.6.1.1";
const SNMP_DISPLAY_BASE: &str = "1.3.6.1.2.1.43.16.5.1";
const SNMP_INTERPRETER_BASE: &str = "1.3.6.1.2.1.43.15.1.1";
const SNMP_MEDIA_PATH_BASE: &str = "1.3.6.1.2.1.43.13.4.1";
const SNMP_IP_ADDR_BASE: &str = "1.3.6.1.2.1.4.20.1";
const SNMP_IF_TABLE_BASE: &str = "1.3.6.1.2.1.2.2.1";

const MAX_COLUMN_STEPS: usize = 16;

const EPSON_STATUS_PATH: &str = "/PRESENTATION/ADVANCED/INFO_PRTINFO/TOP";
const EPSON_USAGE_PATH: &str = "/PRESENTATION/ADVANCED/INFO_MENTINFO/TOP";

static TITLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title>").expect("title regex"));
static INK_SECTION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<ul[^>]*class=['"][^'"]*inksection[^'"]*['"][^>]*>(.*?)</ul>"#)
        .expect("ink section regex")
});
static LIST_ITEM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<li[^>]*>(.*?)</li>").expect("list item regex"));
static COLOR_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<div[^>]*class=['"][^'"]*clrname[^'"]*['"][^>]*>(.*?)</div>"#)
        .expect("color name regex")
});
static GRADIENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?is)linear-gradient\s*\(([^)]*)\)").expect("gradient regex")
});
static PERCENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\d+(?:\.\d+)?)\s*%").expect("percent regex"));
static PRINTER_STATUS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?is)<legend>\s*Printer Status\s*</legend>.*?<div[^>]*class=['"][^'"]*preserve-white-space[^'"]*['"][^>]*>(.*?)</div>"#,
    )
    .expect("printer status regex")
});
static SCANNER_STATUS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?is)<legend>\s*Scanner Status\s*</legend>.*?<div[^>]*class=['"][^'"]*preserve-white-space[^'"]*['"][^>]*>(.*?)</div>"#,
    )
    .expect("scanner status regex")
});
static FIELD_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?is)<fieldset\b[^>]*>|</fieldset>|<legend\b[^>]*>(.*?)</legend>|<dt\b[^>]*>(.*?)</dt>|<dd\b[^>]*>(.*?)</dd>"#,
    )
    .expect("field token regex")
});
static USAGE_TABLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<legend>\s*Number of Pages Sorted by Size.*?</legend>\s*<table[^>]*>(.*?)</table>"#)
        .expect("usage table regex")
});
static TABLE_ROW_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<tr[^>]*>(.*?)</tr>").expect("table row regex"));
static TABLE_CELL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<td[^>]*>(.*?)</td>").expect("table cell regex"));
static HARDWARE_VERSION_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)Hard\s*Ver\.?\s*([0-9A-Za-z._-]+)").expect("hardware regex"));
static FIRMWARE_VERSION_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)Firm\s*Ver\.?\s*([0-9A-Za-z._-]+)").expect("firmware regex"));
static HTML_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<[^>]+>").expect("html tag regex"));

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterSupply {
    color: Option<String>,
    label: Option<String>,
    name: Option<String>,
    part_number: Option<String>,
    percent: Option<u8>,
    level: Option<i64>,
    max_capacity: Option<i64>,
    unit: Option<String>,
    source: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputTray {
    name: Option<String>,
    kind: Option<String>,
    media_width_mm: Option<f64>,
    media_length_mm: Option<f64>,
    max_capacity: Option<i64>,
    capacity_unit: Option<String>,
    current_level: Option<i64>,
    media_type: Option<String>,
    media_color: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputTray {
    name: Option<String>,
    max_capacity: Option<i64>,
    capacity_unit: Option<String>,
    remaining_capacity: Option<i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverStatus {
    name: Option<String>,
    status: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkAddress {
    ip: String,
    mask: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    hostname: Option<String>,
    description: Option<String>,
    interface: Option<String>,
    mac_address: Option<String>,
    link_up: Option<bool>,
    addresses: Vec<NetworkAddress>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterInfo {
    life_count: Option<u64>,
    life_count_unit: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebPaperTray {
    name: Option<String>,
    size: Option<String>,
    media_type: Option<String>,
    remaining: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDetail {
    label: String,
    value: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageEntry {
    label: String,
    count: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBySize {
    size: String,
    simplex_bw: Option<u64>,
    simplex_color: Option<u64>,
    duplex_bw: Option<u64>,
    duplex_color: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebUsage {
    first_printing_date: Option<String>,
    total_pages: Option<u64>,
    bw_pages: Option<u64>,
    color_pages: Option<u64>,
    simplex_pages: Option<u64>,
    duplex_pages: Option<u64>,
    by_size: Vec<UsageBySize>,
    by_function: Vec<UsageEntry>,
    by_language: Vec<UsageEntry>,
    details: Vec<WebDetail>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnmpSource {
    reachable: bool,
    error: Option<String>,
    tables_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSource {
    reachable: bool,
    error: Option<String>,
    requires_password: bool,
    scanner_status: Option<String>,
    paper_trays: Vec<WebPaperTray>,
    details: Vec<WebDetail>,
    usage: Option<WebUsage>,
    usage_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterStatus {
    ip: String,
    online: bool,
    model: Option<String>,
    name: Option<String>,
    serial: Option<String>,
    firmware: Option<String>,
    hardware_version: Option<String>,
    status: Option<String>,
    device_status: Option<String>,
    display: Option<String>,
    error_state: Vec<String>,
    uptime_seconds: Option<u64>,
    network: NetworkInfo,
    counters: CounterInfo,
    supplies: Vec<PrinterSupply>,
    input_trays: Vec<InputTray>,
    output_trays: Vec<OutputTray>,
    covers: Vec<CoverStatus>,
    media_paths: Vec<String>,
    languages: Vec<String>,
    snmp: SnmpSource,
    web: WebSource,
}

struct SnmpProbe {
    reachable: bool,
    error: Option<String>,
    tables_error: Option<String>,
    model: Option<String>,
    name: Option<String>,
    serial: Option<String>,
    firmware: Option<String>,
    hardware_version: Option<String>,
    printer_status: Option<String>,
    device_status: Option<String>,
    display: Option<String>,
    error_state: Vec<String>,
    uptime_seconds: Option<u64>,
    network: NetworkInfo,
    counters: CounterInfo,
    supplies: Vec<PrinterSupply>,
    input_trays: Vec<InputTray>,
    output_trays: Vec<OutputTray>,
    covers: Vec<CoverStatus>,
    media_paths: Vec<String>,
    languages: Vec<String>,
}

impl SnmpProbe {
    fn failed(error: String) -> Self {
        Self {
            reachable: false,
            error: Some(error),
            tables_error: None,
            model: None,
            name: None,
            serial: None,
            firmware: None,
            hardware_version: None,
            printer_status: None,
            device_status: None,
            display: None,
            error_state: Vec::new(),
            uptime_seconds: None,
            network: empty_network(),
            counters: CounterInfo {
                life_count: None,
                life_count_unit: None,
            },
            supplies: Vec::new(),
            input_trays: Vec::new(),
            output_trays: Vec::new(),
            covers: Vec::new(),
            media_paths: Vec::new(),
            languages: Vec::new(),
        }
    }
}

struct WebProbe {
    reachable: bool,
    error: Option<String>,
    model: Option<String>,
    requires_password: bool,
    status: Option<String>,
    scanner_status: Option<String>,
    firmware: Option<String>,
    mac_address: Option<String>,
    supplies: Vec<PrinterSupply>,
    paper_trays: Vec<WebPaperTray>,
    details: Vec<WebDetail>,
    usage: Option<WebUsage>,
    usage_error: Option<String>,
}

impl WebProbe {
    fn failed(error: String) -> Self {
        Self {
            reachable: false,
            error: Some(error),
            model: None,
            requires_password: false,
            status: None,
            scanner_status: None,
            firmware: None,
            mac_address: None,
            supplies: Vec::new(),
            paper_trays: Vec::new(),
            details: Vec::new(),
            usage: None,
            usage_error: None,
        }
    }
}

fn empty_network() -> NetworkInfo {
    NetworkInfo {
        hostname: None,
        description: None,
        interface: None,
        mac_address: None,
        link_up: None,
        addresses: Vec::new(),
    }
}

#[tauri::command]
pub async fn printer_status(
    ip: String,
    community: Option<String>,
) -> Result<PrinterStatus, String> {
    let community = normalize_community(community.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || probe(&ip, &community))
        .await
        .map_err(|error| format!("Printer status task failed: {error}"))?
}

fn normalize_community(value: Option<&str>) -> Result<String, String> {
    let community = value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or("public");

    if community.len() > 64 || community.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err("The SNMP community string is not valid.".to_string());
    }

    Ok(community.to_string())
}

fn probe(ip: &str, community: &str) -> Result<PrinterStatus, String> {
    let address: Ipv4Addr = ip
        .trim()
        .parse()
        .map_err(|_| format!("{ip} is not a valid IPv4 address"))?;
    let ip = address.to_string();
    let snmp = probe_snmp(address, community);
    let web = probe_web(address);
    let mut supplies = merge_supplies(snmp.supplies.clone(), web.supplies.clone());
    enrich_supply_parts(&mut supplies, &web.supplies);
    let online = snmp.reachable || web.reachable;
    let model = non_empty(snmp.model.clone()).or_else(|| non_empty(web.model.clone()));
    let name = non_empty(snmp.name.clone()).or_else(|| non_empty(web.model.clone()));
    let firmware = non_empty(web.firmware.clone()).or_else(|| non_empty(snmp.firmware.clone()));
    let status = non_empty(snmp.printer_status.clone()).or_else(|| non_empty(web.status.clone()));
    let mac_address =
        non_empty(snmp.network.mac_address.clone()).or_else(|| non_empty(web.mac_address.clone()));
    let network = NetworkInfo {
        hostname: snmp.network.hostname,
        description: snmp.network.description,
        interface: snmp.network.interface,
        mac_address,
        link_up: snmp.network.link_up,
        addresses: snmp.network.addresses,
    };
    let counters = if snmp.counters.life_count.is_some() {
        snmp.counters.clone()
    } else if let Some(total) = web.usage.as_ref().and_then(|usage| usage.total_pages) {
        CounterInfo {
            life_count: Some(total),
            life_count_unit: Some("pages".to_string()),
        }
    } else {
        snmp.counters.clone()
    };

    Ok(PrinterStatus {
        ip,
        online,
        model,
        name,
        serial: non_empty(snmp.serial.clone()),
        firmware,
        hardware_version: non_empty(snmp.hardware_version.clone()),
        status,
        device_status: non_empty(snmp.device_status.clone()),
        display: non_empty(snmp.display.clone()),
        error_state: snmp.error_state,
        uptime_seconds: snmp.uptime_seconds,
        network,
        counters,
        supplies,
        input_trays: snmp.input_trays,
        output_trays: snmp.output_trays,
        covers: snmp.covers,
        media_paths: snmp.media_paths,
        languages: snmp.languages,
        snmp: SnmpSource {
            reachable: snmp.reachable,
            error: snmp.error,
            tables_error: snmp.tables_error,
        },
        web: WebSource {
            reachable: web.reachable,
            error: web.error,
            requires_password: web.requires_password,
            scanner_status: non_empty(web.scanner_status),
            paper_trays: web.paper_trays,
            details: web.details,
            usage: web.usage,
            usage_error: non_empty(web.usage_error),
        },
    })
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.trim().is_empty())
}

fn merge_supplies(snmp: Vec<PrinterSupply>, web: Vec<PrinterSupply>) -> Vec<PrinterSupply> {
    if snmp.is_empty() {
        return web;
    }

    let snmp_has_percent = snmp.iter().any(|supply| supply.percent.is_some());
    if !snmp_has_percent && web.iter().any(|supply| supply.percent.is_some()) {
        return web;
    }

    let mut merged = snmp;
    for supply in web {
        let duplicate = merged.iter().any(|existing| match (&existing.color, &supply.color) {
            (Some(left), Some(right)) => left.eq_ignore_ascii_case(right),
            _ => false,
        });
        if !duplicate {
            merged.push(supply);
        }
    }
    merged
}

fn enrich_supply_parts(supplies: &mut [PrinterSupply], web: &[PrinterSupply]) {
    for supply in supplies {
        if supply.part_number.is_some() {
            continue;
        }
        let Some(color) = &supply.color else {
            continue;
        };
        if let Some(found) = web.iter().find(|item| {
            item.part_number.is_some()
                && item
                    .color
                    .as_deref()
                    .is_some_and(|other| other.eq_ignore_ascii_case(color))
        }) {
            supply.part_number = found.part_number.clone();
        }
    }
}

fn probe_snmp(ip: Ipv4Addr, community: &str) -> SnmpProbe {
    let mut client = match SnmpClient::connect(ip, community) {
        Ok(client) => client,
        Err(error) => return SnmpProbe::failed(error),
    };

    let basic = match client.get(&[
        SNMP_SYS_DESCR,
        SNMP_SYS_NAME,
        SNMP_HR_SYSTEM_UPTIME,
        SNMP_HR_DEVICE_DESCR,
        SNMP_HR_DEVICE_STATUS,
        SNMP_HR_PRINTER_STATUS,
        SNMP_HR_PRINTER_ERROR_STATE,
        SNMP_PRT_GENERAL_NAME,
        SNMP_PRT_GENERAL_SERIAL,
        SNMP_PRT_MARKER_UNIT,
        SNMP_PRT_MARKER_LIFE,
        SNMP_EPSON_MODEL,
        SNMP_EPSON_SERIES,
        SNMP_EPSON_SERIAL,
    ]) {
        Ok(vars) => vars,
        Err(error) => return SnmpProbe::failed(error),
    };

    let mut sys_descr = None;
    let mut sys_name = None;
    let mut uptime_ticks = None;
    let mut device_model = None;
    let mut device_status = None;
    let mut printer_status = None;
    let mut error_state = Vec::new();
    let mut general_name = None;
    let mut general_serial = None;
    let mut marker_unit = None;
    let mut life_count = None;
    let mut epson_model = None;
    let mut epson_series = None;
    let mut epson_serial = None;

    for var in &basic {
        match var.oid.as_str() {
            SNMP_SYS_DESCR => sys_descr = octet_text(&var.bytes),
            SNMP_SYS_NAME => sys_name = octet_text(&var.bytes),
            SNMP_HR_SYSTEM_UPTIME => uptime_ticks = unsigned_value(var),
            SNMP_HR_DEVICE_DESCR => device_model = octet_text(&var.bytes),
            SNMP_HR_DEVICE_STATUS => {
                device_status = int_value(var).and_then(device_status_label);
            }
            SNMP_HR_PRINTER_STATUS => {
                printer_status = int_value(var).and_then(printer_status_label);
            }
            SNMP_HR_PRINTER_ERROR_STATE => error_state = decode_error_state(&var.bytes),
            SNMP_PRT_GENERAL_NAME => general_name = octet_text(&var.bytes),
            SNMP_PRT_GENERAL_SERIAL => general_serial = octet_text(&var.bytes),
            SNMP_PRT_MARKER_UNIT => marker_unit = int_value(var),
            SNMP_PRT_MARKER_LIFE => life_count = unsigned_value(var),
            SNMP_EPSON_MODEL => epson_model = octet_text(&var.bytes),
            SNMP_EPSON_SERIES => epson_series = octet_text(&var.bytes),
            SNMP_EPSON_SERIAL => epson_serial = octet_text(&var.bytes),
            _ => {}
        }
    }

    let mut table_errors = Vec::new();
    if life_count.is_none() || marker_unit.is_none() {
        let marker_vars = walk_columns(
            &mut client,
            "markers",
            SNMP_MARKER_BASE,
            &[3, 4],
            &mut table_errors,
        );
        let (walk_unit, walk_life) = parse_marker_counters(&marker_vars);
        if marker_unit.is_none() {
            marker_unit = walk_unit;
        }
        if life_count.is_none() {
            life_count = walk_life;
        }
    }
    let supply_vars = walk_columns(
        &mut client,
        "supplies",
        SNMP_SUPPLIES_BASE,
        &[3, 6, 7, 8, 9],
        &mut table_errors,
    );
    let colorant_vars = walk_columns(
        &mut client,
        "colorants",
        SNMP_COLORANTS_BASE,
        &[4],
        &mut table_errors,
    );
    let input_vars = walk_columns(
        &mut client,
        "input trays",
        SNMP_INPUT_BASE,
        &[2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 21, 22],
        &mut table_errors,
    );
    let output_vars = walk_columns(
        &mut client,
        "output trays",
        SNMP_OUTPUT_BASE,
        &[3, 4, 5, 7],
        &mut table_errors,
    );
    let cover_vars = walk_columns(
        &mut client,
        "covers",
        SNMP_COVER_BASE,
        &[2, 3],
        &mut table_errors,
    );
    let display_vars = walk_columns(
        &mut client,
        "display",
        SNMP_DISPLAY_BASE,
        &[2],
        &mut table_errors,
    );
    let interpreter_vars = walk_columns(
        &mut client,
        "languages",
        SNMP_INTERPRETER_BASE,
        &[5],
        &mut table_errors,
    );
    let media_path_vars = walk_columns(
        &mut client,
        "media paths",
        SNMP_MEDIA_PATH_BASE,
        &[10],
        &mut table_errors,
    );
    let ip_vars = walk_columns(
        &mut client,
        "network addresses",
        SNMP_IP_ADDR_BASE,
        &[1, 3],
        &mut table_errors,
    );
    let interface_vars = walk_columns(
        &mut client,
        "network interface",
        SNMP_IF_TABLE_BASE,
        &[2, 6, 8],
        &mut table_errors,
    );

    let (interface_description, mac_address, link_up) = parse_interface(&interface_vars);
    let firmware = interface_description
        .as_deref()
        .and_then(|text| extract_version(&*FIRMWARE_VERSION_RE, text));
    let hardware_version = interface_description
        .as_deref()
        .and_then(|text| extract_version(&*HARDWARE_VERSION_RE, text));
    let networks = parse_addresses(&ip_vars);

    SnmpProbe {
        reachable: true,
        error: None,
        tables_error: if table_errors.is_empty() {
            None
        } else {
            Some(table_errors.join("; "))
        },
        model: epson_model.or(device_model),
        name: general_name.or(epson_series),
        serial: general_serial.or(epson_serial),
        firmware,
        hardware_version,
        printer_status,
        device_status,
        display: parse_display(&display_vars),
        error_state,
        uptime_seconds: uptime_ticks.map(|ticks| ticks / 100),
        network: NetworkInfo {
            hostname: sys_name,
            description: sys_descr,
            interface: interface_description,
            mac_address,
            link_up,
            addresses: networks,
        },
        counters: CounterInfo {
            life_count,
            life_count_unit: marker_unit.and_then(marker_counter_unit_label),
        },
        supplies: parse_supplies(&supply_vars, &colorant_vars),
        input_trays: parse_input_trays(&input_vars),
        output_trays: parse_output_trays(&output_vars),
        covers: parse_covers(&cover_vars),
        media_paths: parse_media_paths(&media_path_vars),
        languages: parse_languages(&interpreter_vars),
    }
}

fn extract_version(pattern: &Regex, text: &str) -> Option<String> {
    pattern
        .captures(text)
        .and_then(|captures| captures.get(1))
        .map(|matched| matched.as_str().trim().to_string())
        .filter(|value| !value.is_empty())
}

fn walk_columns(
    client: &mut SnmpClient,
    label: &str,
    base: &str,
    columns: &[u32],
    errors: &mut Vec<String>,
) -> Vec<VarBind> {
    let mut all = Vec::new();
    for column in columns {
        let column_base = format!("{base}.{column}");
        let (vars, error) = client.walk(&column_base, MAX_COLUMN_STEPS);
        all.extend(vars);
        if let Some(error) = error {
            errors.push(format!("{label}: {error}"));
            break;
        }
    }
    all
}

struct SnmpClient {
    socket: UdpSocket,
    community: String,
    request_id: i32,
}

impl SnmpClient {
    fn connect(ip: Ipv4Addr, community: &str) -> Result<Self, String> {
        let socket =
            UdpSocket::bind("0.0.0.0:0").map_err(|error| format!("UDP socket failed: {error}"))?;
        socket
            .set_read_timeout(Some(SNMP_TIMEOUT))
            .map_err(|error| format!("UDP timeout setup failed: {error}"))?;
        socket
            .set_write_timeout(Some(SNMP_TIMEOUT))
            .map_err(|error| format!("UDP timeout setup failed: {error}"))?;
        socket
            .connect(SocketAddrV4::new(ip, SNMP_PORT))
            .map_err(|error| format!("UDP connect failed: {error}"))?;

        Ok(Self {
            socket,
            community: community.to_string(),
            request_id: 1,
        })
    }

    fn next_id(&mut self) -> i32 {
        let id = self.request_id;
        self.request_id = self.request_id.wrapping_add(1) & 0x7fff_ffff;
        if self.request_id == 0 {
            self.request_id = 1;
        }
        id
    }

    fn request(&mut self, oids: &[&str], pdu_tag: u8) -> Result<Vec<VarBind>, String> {
        let request_id = self.next_id();
        let packet = build_request(&self.community, oids, pdu_tag, request_id)?;
        self.socket
            .send(&packet)
            .map_err(|error| format!("SNMP send failed: {error}"))?;

        let mut buffer = [0u8; MAX_SNMP_PACKET_BYTES];
        let size = match self.socket.recv(&mut buffer) {
            Ok(size) => size,
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                return Err("timeout".to_string());
            }
            Err(error) => return Err(format!("SNMP receive failed: {error}")),
        };

        let response = parse_response(&buffer[..size], i64::from(request_id))?;
        if response.error_status != 0 {
            return Err(format!(
                "SNMP error status {} at index {}",
                response.error_status, response.error_index
            ));
        }

        Ok(response.vars)
    }

    fn get(&mut self, oids: &[&str]) -> Result<Vec<VarBind>, String> {
        self.request(oids, 0xa0)
    }

    fn get_next(&mut self, oid: &str) -> Result<Option<VarBind>, String> {
        let vars = self.request(&[oid], 0xa1)?;
        let Some(var) = vars.into_iter().next() else {
            return Ok(None);
        };
        if matches!(var.tag, 0x80 | 0x81 | 0x82) {
            return Ok(None);
        }
        Ok(Some(var))
    }

    fn walk(&mut self, base: &str, max_steps: usize) -> (Vec<VarBind>, Option<String>) {
        let mut current = base.to_string();
        let mut vars = Vec::new();

        for _ in 0..max_steps {
            match self.get_next(&current) {
                Ok(Some(var)) => {
                    if !oid_under(&var.oid, base) || var.oid == current {
                        break;
                    }
                    current = var.oid.clone();
                    vars.push(var);
                }
                Ok(None) => break,
                Err(error) => return (vars, Some(error)),
            }
        }

        (vars, None)
    }
}

struct VarBind {
    oid: String,
    tag: u8,
    bytes: Vec<u8>,
}

struct SnmpResponse {
    error_status: i64,
    error_index: i64,
    vars: Vec<VarBind>,
}

struct BerReader<'a> {
    data: &'a [u8],
    offset: usize,
}

impl<'a> BerReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, offset: 0 }
    }

    fn is_empty(&self) -> bool {
        self.offset >= self.data.len()
    }

    fn read_byte(&mut self) -> Option<u8> {
        let byte = *self.data.get(self.offset)?;
        self.offset += 1;
        Some(byte)
    }

    fn read_tlv(&mut self) -> Result<(u8, &'a [u8]), String> {
        let tag = self.read_byte().ok_or("Truncated BER value")?;
        let first = self.read_byte().ok_or("Truncated BER length")?;
        let length = if first & 0x80 == 0 {
            usize::from(first)
        } else {
            let count = usize::from(first & 0x7f);
            if count == 0 || count > 4 {
                return Err("Unsupported BER length".to_string());
            }
            let mut length = 0usize;
            for _ in 0..count {
                let byte = self.read_byte().ok_or("Truncated BER length")?;
                length = (length << 8) | usize::from(byte);
            }
            length
        };
        let end = self
            .offset
            .checked_add(length)
            .ok_or("BER length overflow")?;
        if end > self.data.len() {
            return Err("Truncated BER contents".to_string());
        }
        let bytes = &self.data[self.offset..end];
        self.offset = end;
        Ok((tag, bytes))
    }
}

fn parse_response(data: &[u8], expected_id: i64) -> Result<SnmpResponse, String> {
    let mut outer = BerReader::new(data);
    let (outer_tag, outer_bytes) = outer.read_tlv()?;
    if outer_tag != 0x30 {
        return Err("SNMP response is not a sequence".to_string());
    }

    let mut message = BerReader::new(outer_bytes);
    let (version_tag, version_bytes) = message.read_tlv()?;
    if version_tag != 0x02 || decode_int(version_bytes).is_none() {
        return Err("SNMP response has an invalid version".to_string());
    }
    let (community_tag, _) = message.read_tlv()?;
    if community_tag != 0x04 {
        return Err("SNMP response has an invalid community".to_string());
    }
    let (pdu_tag, pdu_bytes) = message.read_tlv()?;
    if pdu_tag != 0xa2 {
        return Err(format!("Unexpected SNMP PDU 0x{pdu_tag:02x}"));
    }

    let mut pdu = BerReader::new(pdu_bytes);
    let request_id = read_integer_tlv(&mut pdu)?;
    if request_id != expected_id {
        return Err("SNMP response id did not match the request".to_string());
    }
    let error_status = read_integer_tlv(&mut pdu)?;
    let error_index = read_integer_tlv(&mut pdu)?;
    let (list_tag, list_bytes) = pdu.read_tlv()?;
    if list_tag != 0x30 {
        return Err("SNMP response has an invalid variable list".to_string());
    }

    let mut list = BerReader::new(list_bytes);
    let mut vars = Vec::new();
    while !list.is_empty() {
        let (varbind_tag, varbind_bytes) = list.read_tlv()?;
        if varbind_tag != 0x30 {
            return Err("SNMP response has an invalid variable binding".to_string());
        }
        let mut varbind = BerReader::new(varbind_bytes);
        let (oid_tag, oid_bytes) = varbind.read_tlv()?;
        if oid_tag != 0x06 {
            return Err("SNMP response has an invalid OID".to_string());
        }
        let oid = decode_oid(oid_bytes).ok_or("SNMP response has an invalid OID")?;
        let (value_tag, value_bytes) = varbind.read_tlv()?;
        vars.push(VarBind {
            oid,
            tag: value_tag,
            bytes: value_bytes.to_vec(),
        });
    }

    Ok(SnmpResponse {
        error_status,
        error_index,
        vars,
    })
}

fn read_integer_tlv(reader: &mut BerReader<'_>) -> Result<i64, String> {
    let (tag, bytes) = reader.read_tlv()?;
    if tag != 0x02 {
        return Err("SNMP response expected an integer".to_string());
    }
    decode_int(bytes).ok_or_else(|| "SNMP response has an invalid integer".to_string())
}

fn build_request(
    community: &str,
    oids: &[&str],
    pdu_tag: u8,
    request_id: i32,
) -> Result<Vec<u8>, String> {
    let mut varbinds = Vec::new();
    for oid in oids {
        let mut varbind = Vec::new();
        encode_oid(oid, &mut varbind)?;
        varbind.extend_from_slice(&[0x05, 0x00]);
        encode_tlv(0x30, &varbind, &mut varbinds);
    }

    let mut pdu = Vec::new();
    encode_integer(i64::from(request_id), &mut pdu);
    encode_integer(0, &mut pdu);
    encode_integer(0, &mut pdu);
    encode_tlv(0x30, &varbinds, &mut pdu);

    let mut message = Vec::new();
    encode_integer(1, &mut message);
    encode_tlv(0x04, community.as_bytes(), &mut message);
    encode_tlv(pdu_tag, &pdu, &mut message);

    let mut packet = Vec::new();
    encode_tlv(0x30, &message, &mut packet);
    Ok(packet)
}

fn encode_tlv(tag: u8, contents: &[u8], out: &mut Vec<u8>) {
    out.push(tag);
    encode_length(contents.len(), out);
    out.extend_from_slice(contents);
}

fn encode_length(length: usize, out: &mut Vec<u8>) {
    if length < 0x80 {
        out.push(length as u8);
        return;
    }

    let bytes = length.to_be_bytes();
    let first = bytes
        .iter()
        .position(|&byte| byte != 0)
        .unwrap_or(bytes.len() - 1);
    let count = bytes.len() - first;
    out.push(0x80 | count as u8);
    out.extend_from_slice(&bytes[first..]);
}

fn encode_integer(value: i64, out: &mut Vec<u8>) {
    let bytes = value.to_be_bytes();
    let mut start = 0;
    while start < bytes.len() - 1 {
        let current = bytes[start];
        let next_sign = bytes[start + 1] & 0x80 != 0;
        if (current == 0x00 && !next_sign) || (current == 0xff && next_sign) {
            start += 1;
        } else {
            break;
        }
    }
    encode_tlv(0x02, &bytes[start..], out);
}

fn encode_oid(oid: &str, out: &mut Vec<u8>) -> Result<(), String> {
    let arcs: Vec<u64> = oid
        .split('.')
        .map(|part| {
            part.parse::<u64>()
                .map_err(|_| format!("Invalid OID: {oid}"))
        })
        .collect::<Result<_, _>>()?;

    if arcs.len() < 2 || arcs[0] > 2 {
        return Err(format!("Invalid OID: {oid}"));
    }

    let mut body = Vec::new();
    encode_subidentifier(arcs[0] * 40 + arcs[1], &mut body);
    for arc in &arcs[2..] {
        encode_subidentifier(*arc, &mut body);
    }
    encode_tlv(0x06, &body, out);
    Ok(())
}

fn encode_subidentifier(mut value: u64, out: &mut Vec<u8>) {
    let mut bytes = [0u8; 10];
    let mut count = 0;
    bytes[count] = (value & 0x7f) as u8;
    count += 1;
    value >>= 7;

    while value > 0 {
        bytes[count] = ((value & 0x7f) as u8) | 0x80;
        count += 1;
        value >>= 7;
    }

    for index in (0..count).rev() {
        out.push(bytes[index]);
    }
}

fn decode_int(bytes: &[u8]) -> Option<i64> {
    if bytes.is_empty() || bytes.len() > 8 {
        return None;
    }

    let mut value: i64 = if bytes[0] & 0x80 != 0 { -1 } else { 0 };
    for &byte in bytes {
        value = (value << 8) | i64::from(byte);
    }
    Some(value)
}

fn unsigned_value(var: &VarBind) -> Option<u64> {
    if !matches!(var.tag, 0x02 | 0x41 | 0x42 | 0x43 | 0x46) {
        return None;
    }
    decode_unsigned(&var.bytes)
}

fn decode_unsigned(bytes: &[u8]) -> Option<u64> {
    if bytes.is_empty() || bytes.len() > 8 {
        return None;
    }
    let mut value: u64 = 0;
    for &byte in bytes {
        value = (value << 8) | u64::from(byte);
    }
    Some(value)
}

fn decode_oid(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }

    let mut subids = Vec::new();
    let mut value: u64 = 0;
    let mut in_progress = false;

    for &byte in bytes {
        value = value.checked_mul(128)?.checked_add(u64::from(byte & 0x7f))?;
        in_progress = true;
        if byte & 0x80 == 0 {
            subids.push(value);
            value = 0;
            in_progress = false;
        }
    }

    if in_progress || subids.is_empty() {
        return None;
    }

    let first = subids[0];
    let (a, b) = if first < 40 {
        (0, first)
    } else if first < 80 {
        (1, first - 40)
    } else {
        (2, first - 80)
    };

    let mut parts = vec![a.to_string(), b.to_string()];
    for subid in &subids[1..] {
        parts.push(subid.to_string());
    }
    Some(parts.join("."))
}

fn oid_under(oid: &str, base: &str) -> bool {
    oid == base || (oid.starts_with(base) && oid.as_bytes().get(base.len()) == Some(&b'.'))
}

fn parse_table_oid(oid: &str, base: &str) -> Option<(u32, Vec<u64>)> {
    let rest = oid.strip_prefix(base)?.strip_prefix('.')?;
    let mut parts = rest.split('.');
    let column = parts.next()?.parse::<u32>().ok()?;
    let mut indices = Vec::new();
    for part in parts {
        indices.push(part.parse::<u64>().ok()?);
    }
    if indices.is_empty() {
        return None;
    }
    Some((column, indices))
}

fn parse_marker_counters(vars: &[VarBind]) -> (Option<i64>, Option<u64>) {
    let mut rows: BTreeMap<Vec<u64>, (Option<i64>, Option<u64>)> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_MARKER_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            3 => row.0 = int_value(var),
            4 => row.1 = unsigned_value(var),
            _ => {}
        }
    }

    for (unit, life) in rows.into_values() {
        if unit.is_some() || life.is_some() {
            return (unit, life);
        }
    }
    (None, None)
}

#[derive(Default)]
struct SupplyRow {
    colorant_index: Option<i64>,
    description: Option<String>,
    unit_code: Option<i64>,
    max_capacity: Option<i64>,
    level: Option<i64>,
}

fn parse_supplies(supply_vars: &[VarBind], colorant_vars: &[VarBind]) -> Vec<PrinterSupply> {
    let colorants = parse_colorants(colorant_vars);
    let mut rows: BTreeMap<Vec<u64>, SupplyRow> = BTreeMap::new();

    for var in supply_vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_SUPPLIES_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            3 => row.colorant_index = decode_int(&var.bytes),
            6 => row.description = octet_text(&var.bytes),
            7 => row.unit_code = decode_int(&var.bytes),
            8 => row.max_capacity = decode_int(&var.bytes),
            9 => row.level = decode_int(&var.bytes),
            _ => {}
        }
    }

    let mut supplies = Vec::new();
    for (indices, row) in rows {
        if row.description.is_none() && row.level.is_none() && row.max_capacity.is_none() {
            continue;
        }

        let colorant_name = colorant_for(&colorants, &indices, row.colorant_index);
        let color_source = colorant_name
            .as_deref()
            .or(row.description.as_deref())
            .unwrap_or("");
        let color = normalize_color(color_source);
        let percent = compute_percent(row.level, row.max_capacity, row.unit_code);
        let unit = row.unit_code.map(unit_label);

        supplies.push(PrinterSupply {
            color,
            label: None,
            name: row.description.map(|value| clip_text(&value, 120)),
            part_number: None,
            percent,
            level: row.level,
            max_capacity: row.max_capacity,
            unit,
            source: "snmp".to_string(),
        });
    }

    supplies
}

fn parse_colorants(vars: &[VarBind]) -> HashMap<Vec<u64>, String> {
    let mut map = HashMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_COLORANTS_BASE) else {
            continue;
        };
        if column == 4 {
            if let Some(value) = octet_text(&var.bytes) {
                map.insert(indices, value);
            }
        }
    }
    map
}

fn colorant_for(
    map: &HashMap<Vec<u64>, String>,
    indices: &[u64],
    colorant_index: Option<i64>,
) -> Option<String> {
    if let Some(name) = map.get(indices) {
        return Some(name.clone());
    }

    if let Some(colorant) = colorant_index.filter(|value| *value > 0) {
        if let Some(marker) = indices.first().copied() {
            let key = vec![marker, colorant as u64];
            if let Some(name) = map.get(&key) {
                return Some(name.clone());
            }
        }
        let key = vec![colorant as u64];
        if let Some(name) = map.get(&key) {
            return Some(name.clone());
        }
    }

    None
}

fn compute_percent(
    level: Option<i64>,
    max_capacity: Option<i64>,
    unit_code: Option<i64>,
) -> Option<u8> {
    let level = level?;
    if level < 0 {
        return None;
    }

    if unit_code == Some(19) {
        return Some(level.clamp(0, 100) as u8);
    }

    let max = max_capacity?;
    if max <= 0 {
        return None;
    }

    let percent = ((level as f64 / max as f64) * 100.0).round();
    Some(percent.clamp(0.0, 100.0) as u8)
}

fn unit_label(code: i64) -> String {
    match code {
        1 => "other".to_string(),
        2 => "unknown".to_string(),
        19 => "percent".to_string(),
        other => format!("unit code {other}"),
    }
}

fn int_value(var: &VarBind) -> Option<i64> {
    if var.tag != 0x02 {
        return None;
    }
    decode_int(&var.bytes)
}

fn octet_text(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }

    let text = String::from_utf8_lossy(bytes);
    let cleaned: String = text
        .chars()
        .map(|character| if character.is_control() { ' ' } else { character })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");

    if trimmed.is_empty() {
        None
    } else {
        Some(clip_text(&trimmed, 160))
    }
}

fn clip_text(value: &str, max: usize) -> String {
    let text = value.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut clipped: String = text.chars().take(max.saturating_sub(1)).collect();
    clipped.push('…');
    clipped
}

fn normalize_color(raw: &str) -> Option<String> {
    let text = raw.trim().to_ascii_lowercase();
    if text.is_empty() {
        return None;
    }

    if matches!(text.as_str(), "bk" | "k" | "black") || text.contains("black") {
        return Some("black".to_string());
    }
    if matches!(text.as_str(), "lc" | "light cyan") || text.contains("light cyan") {
        return Some("light cyan".to_string());
    }
    if matches!(text.as_str(), "lm" | "light magenta") || text.contains("light magenta") {
        return Some("light magenta".to_string());
    }
    if matches!(text.as_str(), "c" | "cyan") || text.contains("cyan") {
        return Some("cyan".to_string());
    }
    if matches!(text.as_str(), "m" | "magenta") || text.contains("magenta") {
        return Some("magenta".to_string());
    }
    if matches!(text.as_str(), "y" | "yellow") || text.contains("yellow") {
        return Some("yellow".to_string());
    }
    if matches!(text.as_str(), "g" | "gray" | "grey")
        || text.contains("gray")
        || text.contains("grey")
    {
        return Some("gray".to_string());
    }
    if matches!(text.as_str(), "mb" | "maintenance" | "waste")
        || text.contains("maintenance")
        || text.contains("waste")
    {
        return Some("maintenance".to_string());
    }

    None
}

fn device_status_label(value: i64) -> Option<String> {
    Some(
        match value {
            1 => "unknown",
            2 => "running",
            3 => "warning",
            4 => "testing",
            5 => "down",
            _ => return None,
        }
        .to_string(),
    )
}

fn printer_status_label(value: i64) -> Option<String> {
    Some(
        match value {
            1 => "other",
            2 => "unknown",
            3 => "idle",
            4 => "printing",
            5 => "warmup",
            _ => return None,
        }
        .to_string(),
    )
}

fn marker_counter_unit_label(code: i64) -> Option<String> {
    Some(
        match code {
            3 => "ten-thousandths of an inch",
            4 => "micrometers",
            5 => "characters",
            6 => "lines",
            7 => "impressions",
            8 => "sheets",
            9 => "dot rows",
            11 => "hours",
            16 => "feet",
            17 => "meters",
            _ => return None,
        }
        .to_string(),
    )
}

fn input_kind_label(code: i64) -> Option<String> {
    Some(
        match code {
            1 => "other",
            2 => "unknown",
            3 => "sheet feed tray",
            4 => "sheet feeder",
            5 => "manual feed",
            6 => "continuous roll",
            7 => "fanfold",
            _ => return None,
        }
        .to_string(),
    )
}

fn capacity_unit_label(code: i64) -> Option<String> {
    Some(
        match code {
            1 => "other",
            2 => "unknown",
            3 => "ten-thousandths of an inch",
            4 => "micrometers",
            8 => "sheets",
            16 => "feet",
            17 => "meters",
            18 => "items",
            19 => "percent",
            _ => return None,
        }
        .to_string(),
    )
}

fn cover_status_label(code: i64) -> Option<String> {
    Some(
        match code {
            1 => "other",
            3 => "open",
            4 => "closed",
            5 => "interlock open",
            6 => "interlock closed",
            _ => return None,
        }
        .to_string(),
    )
}

fn decode_error_state(bytes: &[u8]) -> Vec<String> {
    const FIRST_BYTE: [&str; 8] = [
        "low paper",
        "no paper",
        "low ink or toner",
        "no ink or toner",
        "door open",
        "jammed",
        "offline",
        "service requested",
    ];
    const SECOND_BYTE: [&str; 7] = [
        "input tray missing",
        "output tray missing",
        "supply missing",
        "output tray nearly full",
        "output tray full",
        "input tray empty",
        "maintenance overdue",
    ];

    let mut states = Vec::new();
    if let Some(&first) = bytes.first() {
        for (bit, label) in FIRST_BYTE.iter().enumerate() {
            if first & (1 << bit) != 0 {
                states.push((*label).to_string());
            }
        }
    }
    if let Some(&second) = bytes.get(1) {
        for (bit, label) in SECOND_BYTE.iter().enumerate() {
            if second & (1 << bit) != 0 {
                states.push((*label).to_string());
            }
        }
    }
    states
}

#[derive(Default)]
struct InputRow {
    kind_code: Option<i64>,
    dim_unit: Option<i64>,
    declared_feed: Option<i64>,
    declared_xfeed: Option<i64>,
    chosen_feed: Option<i64>,
    chosen_xfeed: Option<i64>,
    capacity_unit: Option<i64>,
    max_capacity: Option<i64>,
    current_level: Option<i64>,
    name: Option<String>,
    media_type: Option<String>,
    media_color: Option<String>,
}

fn parse_input_trays(vars: &[VarBind]) -> Vec<InputTray> {
    let mut rows: BTreeMap<Vec<u64>, InputRow> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_INPUT_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            2 => row.kind_code = int_value(var),
            3 => row.dim_unit = int_value(var),
            4 => row.declared_feed = int_value(var),
            5 => row.declared_xfeed = int_value(var),
            6 => row.chosen_feed = int_value(var),
            7 => row.chosen_xfeed = int_value(var),
            8 => row.capacity_unit = int_value(var),
            9 => row.max_capacity = int_value(var),
            10 => row.current_level = int_value(var),
            13 => row.name = octet_text(&var.bytes),
            21 => row.media_type = octet_text(&var.bytes),
            22 => row.media_color = octet_text(&var.bytes),
            _ => {}
        }
    }

    rows.into_values()
        .filter(|row| row.name.is_some() || row.max_capacity.is_some() || row.current_level.is_some())
        .map(|row| {
            let feed = row
                .chosen_feed
                .filter(|value| *value > 0)
                .or(row.declared_feed);
            let xfeed = row
                .chosen_xfeed
                .filter(|value| *value > 0)
                .or(row.declared_xfeed);
            InputTray {
                name: row.name.map(|value| clip_text(&value, 80)),
                kind: row.kind_code.and_then(input_kind_label),
                media_width_mm: to_mm(xfeed, row.dim_unit),
                media_length_mm: to_mm(feed, row.dim_unit),
                max_capacity: row.max_capacity,
                capacity_unit: row.capacity_unit.and_then(capacity_unit_label),
                current_level: row.current_level,
                media_type: row.media_type.map(|value| clip_text(&value, 60)),
                media_color: row.media_color.map(|value| clip_text(&value, 60)),
            }
        })
        .collect()
}

fn to_mm(value: Option<i64>, unit: Option<i64>) -> Option<f64> {
    let value = value.filter(|number| *number > 0)?;
    let millimeters = match unit {
        Some(3) => value as f64 * 0.0001 * 25.4,
        Some(4) => value as f64 / 1000.0,
        _ => return None,
    };
    Some((millimeters * 10.0).round() / 10.0)
}

#[derive(Default)]
struct OutputRow {
    capacity_unit: Option<i64>,
    max_capacity: Option<i64>,
    remaining_capacity: Option<i64>,
    name: Option<String>,
}

fn parse_output_trays(vars: &[VarBind]) -> Vec<OutputTray> {
    let mut rows: BTreeMap<Vec<u64>, OutputRow> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_OUTPUT_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            3 => row.capacity_unit = int_value(var),
            4 => row.max_capacity = int_value(var),
            5 => row.remaining_capacity = int_value(var),
            7 => row.name = octet_text(&var.bytes),
            _ => {}
        }
    }

    rows.into_values()
        .filter(|row| {
            row.name.is_some()
                || row.max_capacity.is_some()
                || row.remaining_capacity.is_some()
        })
        .map(|row| OutputTray {
            name: row.name.map(|value| clip_text(&value, 80)),
            max_capacity: row.max_capacity,
            capacity_unit: row.capacity_unit.and_then(capacity_unit_label),
            remaining_capacity: row.remaining_capacity,
        })
        .collect()
}

#[derive(Default)]
struct CoverRow {
    name: Option<String>,
    status_code: Option<i64>,
}

fn parse_covers(vars: &[VarBind]) -> Vec<CoverStatus> {
    let mut rows: BTreeMap<Vec<u64>, CoverRow> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_COVER_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            2 => row.name = octet_text(&var.bytes),
            3 => row.status_code = int_value(var),
            _ => {}
        }
    }

    rows.into_values()
        .filter(|row| row.name.is_some() || row.status_code.is_some())
        .map(|row| CoverStatus {
            name: row.name.map(|value| clip_text(&value, 80)),
            status: row.status_code.and_then(cover_status_label),
        })
        .collect()
}

fn parse_display(vars: &[VarBind]) -> Option<String> {
    let mut lines = Vec::new();
    for var in vars {
        let Some((column, _)) = parse_table_oid(&var.oid, SNMP_DISPLAY_BASE) else {
            continue;
        };
        if column == 2 {
            if let Some(value) = octet_text(&var.bytes) {
                lines.push(value);
            }
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(clip_text(&lines.join(" "), 160))
    }
}

fn parse_languages(vars: &[VarBind]) -> Vec<String> {
    let mut values = Vec::new();
    for var in vars {
        let Some((column, _)) = parse_table_oid(&var.oid, SNMP_INTERPRETER_BASE) else {
            continue;
        };
        if column != 5 {
            continue;
        }
        let Some(value) = octet_text(&var.bytes) else {
            continue;
        };
        if value.eq_ignore_ascii_case("other") || values.iter().any(|item| item == &value) {
            continue;
        }
        values.push(clip_text(&value, 60));
        if values.len() >= 12 {
            break;
        }
    }
    values
}

fn parse_media_paths(vars: &[VarBind]) -> Vec<String> {
    let mut values = Vec::new();
    for var in vars {
        let Some((column, _)) = parse_table_oid(&var.oid, SNMP_MEDIA_PATH_BASE) else {
            continue;
        };
        if column != 10 {
            continue;
        }
        let Some(value) = octet_text(&var.bytes) else {
            continue;
        };
        if values.iter().any(|item| item == &value) {
            continue;
        }
        values.push(clip_text(&value, 60));
        if values.len() >= 8 {
            break;
        }
    }
    values
}

fn ip_value(var: &VarBind) -> Option<String> {
    if var.tag == 0x40 && var.bytes.len() == 4 {
        return Some(format!(
            "{}.{}.{}.{}",
            var.bytes[0], var.bytes[1], var.bytes[2], var.bytes[3]
        ));
    }
    octet_text(&var.bytes)
}

fn parse_addresses(vars: &[VarBind]) -> Vec<NetworkAddress> {
    let mut rows: BTreeMap<Vec<u64>, (Option<String>, Option<String>)> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_IP_ADDR_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            1 => row.0 = ip_value(var),
            3 => row.1 = ip_value(var),
            _ => {}
        }
    }

    rows.into_values()
        .filter_map(|(ip, mask)| ip.map(|ip| NetworkAddress { ip, mask }))
        .collect()
}

fn parse_interface(vars: &[VarBind]) -> (Option<String>, Option<String>, Option<bool>) {
    #[derive(Default)]
    struct InterfaceRow {
        description: Option<String>,
        mac_address: Option<String>,
        oper_status: Option<i64>,
    }

    let mut rows: BTreeMap<Vec<u64>, InterfaceRow> = BTreeMap::new();
    for var in vars {
        let Some((column, indices)) = parse_table_oid(&var.oid, SNMP_IF_TABLE_BASE) else {
            continue;
        };
        let row = rows.entry(indices).or_default();
        match column {
            2 => row.description = octet_text(&var.bytes),
            6 => row.mac_address = mac_text(&var.bytes),
            8 => row.oper_status = int_value(var),
            _ => {}
        }
    }

    let Some(row) = rows.into_values().find(|row| {
        row.description.is_some() || row.mac_address.is_some() || row.oper_status.is_some()
    }) else {
        return (None, None, None);
    };
    let link_up = row.oper_status.map(|status| status == 1);
    (row.description, row.mac_address, link_up)
}

fn mac_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 6 {
        return None;
    }
    let parts: Vec<String> = bytes
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02X}"))
        .collect();
    Some(parts.join(":"))
}

#[derive(Debug)]
struct NoCertificateVerification(Arc<CryptoProvider>);

impl ServerCertVerifier for NoCertificateVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        // Local printers ship self-signed certificates. This probe only reads
        // the public status page and never sends credentials.
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        // The certificate is not trusted and no credentials are sent. Skipping
        // the handshake signature check also accepts older printer TLS stacks.
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn web_agent() -> Result<ureq::Agent, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls_config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|error| format!("TLS setup failed: {error}"))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(NoCertificateVerification(provider)))
        .with_no_client_auth();

    Ok(ureq::AgentBuilder::new()
        .user_agent("Loupe AI printer status probe")
        .timeout_connect(WEB_CONNECT_TIMEOUT)
        .timeout(WEB_TIMEOUT)
        .redirects(3)
        .tls_config(Arc::new(tls_config))
        .build())
}

fn fetch_epson_page(
    agent: &ureq::Agent,
    ip: Ipv4Addr,
    path: &str,
    prefer_https: bool,
) -> Result<(String, bool), String> {
    let schemes = if prefer_https {
        ["https", "http"]
    } else {
        ["http", "https"]
    };
    let mut last_error = "No response".to_string();

    for scheme in schemes {
        let url = format!("{scheme}://{ip}{path}");
        match agent.get(&url).call() {
            Ok(response) => match read_limited(response) {
                Ok(body) => return Ok((body, scheme == "https")),
                Err(error) => last_error = error,
            },
            Err(ureq::Error::Status(status, _)) => {
                last_error = format!("HTTP {status}");
            }
            Err(ureq::Error::Transport(error)) => {
                last_error = describe_transport(&error);
            }
        }
    }

    Err(last_error)
}

fn page_requires_password(body: &str) -> bool {
    body.contains("FORCE_PASSWORD")
        || body.contains("PASSWORD/TOP")
        || body.contains("INPUTT_PASSWORD")
        || body.contains("Current password")
}

fn probe_web(ip: Ipv4Addr) -> WebProbe {
    let agent = match web_agent() {
        Ok(agent) => agent,
        Err(error) => return WebProbe::failed(error),
    };

    let (body, used_https) = match fetch_epson_page(&agent, ip, EPSON_STATUS_PATH, true) {
        Ok(page) => page,
        Err(error) => return WebProbe::failed(error),
    };

    let model = TITLE_RE
        .captures(&body)
        .and_then(|captures| captures.get(1))
        .map(|matched| clean_html_text(matched.as_str()))
        .filter(|text| !text.is_empty());
    let requires_password = page_requires_password(&body);
    let status = PRINTER_STATUS_RE
        .captures(&body)
        .and_then(|captures| captures.get(1))
        .map(|matched| clean_html_text(matched.as_str()))
        .filter(|text| !text.is_empty());

    if requires_password {
        return WebProbe {
            reachable: true,
            error: None,
            model,
            requires_password: true,
            status,
            scanner_status: None,
            firmware: None,
            mac_address: None,
            supplies: Vec::new(),
            paper_trays: Vec::new(),
            details: Vec::new(),
            usage: None,
            usage_error: None,
        };
    }

    let fields = parse_web_fields(&body);
    let mut supplies = parse_epson_supplies(&body);
    for supply in &mut supplies {
        if let Some(color) = &supply.color {
            if let Some(part) = fields.part_numbers.get(color) {
                supply.part_number = Some(clip_text(part, 60));
            }
        }
    }

    let (usage, usage_error) = match fetch_epson_page(&agent, ip, EPSON_USAGE_PATH, used_https) {
        Ok((usage_body, _)) => {
            if page_requires_password(&usage_body) {
                (None, Some("Web usage page requires a password".to_string()))
            } else {
                (Some(parse_web_usage(&usage_body)), None)
            }
        }
        Err(error) => (None, Some(error)),
    };

    WebProbe {
        reachable: true,
        error: None,
        model,
        requires_password: false,
        status,
        scanner_status: fields.scanner_status,
        firmware: fields.firmware,
        mac_address: fields.mac_address,
        supplies,
        paper_trays: fields.paper_trays,
        details: fields.details,
        usage,
        usage_error,
    }
}

fn read_limited(response: ureq::Response) -> Result<String, String> {
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_HTML_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("read failed: {error}"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn describe_transport(error: &ureq::Transport) -> String {
    let text = error.to_string();
    let lower = text.to_ascii_lowercase();
    if lower.contains("timed out") || lower.contains("timeout") {
        return "Connection timed out".to_string();
    }
    if lower.contains("refused") {
        return "Connection refused".to_string();
    }
    clip_text(&text, 120)
}

struct WebField {
    group: Option<String>,
    key: String,
    value: String,
}

struct ParsedWebFields {
    scanner_status: Option<String>,
    firmware: Option<String>,
    mac_address: Option<String>,
    paper_trays: Vec<WebPaperTray>,
    details: Vec<WebDetail>,
    part_numbers: HashMap<String, String>,
}

fn extract_web_fields(body: &str) -> Vec<WebField> {
    let mut stack: Vec<Option<String>> = Vec::new();
    let mut pending_key: Option<String> = None;
    let mut raw_fields = Vec::new();

    for captures in FIELD_TOKEN_RE.captures_iter(body) {
        let Some(token) = captures.get(0) else {
            continue;
        };
        let lower = token.as_str().to_ascii_lowercase();

        if lower.starts_with("<fieldset") {
            stack.push(None);
            continue;
        }
        if lower.starts_with("</fieldset") {
            stack.pop();
            pending_key = None;
            continue;
        }
        if let Some(matched) = captures.get(1) {
            let legend = clean_html_text(matched.as_str());
            if !legend.is_empty() {
                if let Some(top) = stack.last_mut() {
                    *top = Some(legend);
                }
            }
            continue;
        }
        if let Some(matched) = captures.get(2) {
            let key = clean_field_label(matched.as_str());
            if !key.is_empty() {
                pending_key = Some(key);
            }
            continue;
        }
        if let Some(matched) = captures.get(3) {
            let Some(key) = pending_key.take() else {
                continue;
            };
            let value = clean_html_text(matched.as_str());
            let group = stack.iter().rev().find_map(|item| item.clone());
            raw_fields.push(WebField { group, key, value });
        }
    }

    raw_fields
}

fn parse_count(value: &str) -> Option<u64> {
    let cleaned: String = value
        .chars()
        .filter(|character| character.is_ascii_digit())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    cleaned.parse::<u64>().ok()
}

fn parse_usage_by_size(body: &str) -> Vec<UsageBySize> {
    let Some(table) = USAGE_TABLE_RE
        .captures(body)
        .and_then(|captures| captures.get(1))
    else {
        return Vec::new();
    };

    let mut rows = Vec::new();
    for row in TABLE_ROW_RE.captures_iter(table.as_str()) {
        let Some(row) = row.get(1) else {
            continue;
        };
        let cells: Vec<String> = TABLE_CELL_RE
            .captures_iter(row.as_str())
            .filter_map(|capture| capture.get(1))
            .map(|cell| clean_html_text(cell.as_str()))
            .collect();
        if cells.len() < 5 {
            continue;
        }
        let Some(simplex_bw) = parse_count(&cells[1]) else {
            continue;
        };
        rows.push(UsageBySize {
            size: clip_text(&cells[0], 40),
            simplex_bw: Some(simplex_bw),
            simplex_color: parse_count(&cells[2]),
            duplex_bw: parse_count(&cells[3]),
            duplex_color: parse_count(&cells[4]),
        });
        if rows.len() >= 12 {
            break;
        }
    }
    rows
}

fn parse_web_usage(body: &str) -> WebUsage {
    let fields = extract_web_fields(body);
    let mut usage = WebUsage {
        first_printing_date: None,
        total_pages: None,
        bw_pages: None,
        color_pages: None,
        simplex_pages: None,
        duplex_pages: None,
        by_size: parse_usage_by_size(body),
        by_function: Vec::new(),
        by_language: Vec::new(),
        details: Vec::new(),
    };

    for field in fields {
        let key_lower = field.key.to_ascii_lowercase();
        let group = field.group.unwrap_or_default();
        let group_lower = group.to_ascii_lowercase();
        let value = field.value.trim();
        if value.is_empty() {
            continue;
        }

        match key_lower.as_str() {
            "first printing date" => {
                usage.first_printing_date = Some(clip_text(value, 40));
                continue;
            }
            "total number of pages" => {
                usage.total_pages = parse_count(value);
                continue;
            }
            "total number of b&w pages" => {
                usage.bw_pages = parse_count(value);
                continue;
            }
            "total number of color pages" => {
                usage.color_pages = parse_count(value);
                continue;
            }
            "total number of 1-sided printing pages" => {
                usage.simplex_pages = parse_count(value);
                continue;
            }
            "total number of 2-sided printing pages" => {
                usage.duplex_pages = parse_count(value);
                continue;
            }
            _ => {}
        }

        if group_lower.contains("sorted by function") {
            if let Some(count) = parse_count(value) {
                usage.by_function.push(UsageEntry {
                    label: clip_text(&field.key, 60),
                    count: Some(count),
                });
            }
            continue;
        }
        if group_lower.contains("sorted by print language") {
            if let Some(count) = parse_count(value) {
                usage.by_language.push(UsageEntry {
                    label: clip_text(&field.key, 60),
                    count: Some(count),
                });
            }
            continue;
        }
        if group_lower.contains("printing information") {
            if let Some(count) = parse_count(value) {
                usage.details.push(WebDetail {
                    label: clip_text(&field.key, 60),
                    value: count.to_string(),
                });
            }
            continue;
        }
        if usage.details.len() < 12 {
            let label = if group.is_empty() {
                field.key.clone()
            } else {
                format!("{group}: {}", field.key)
            };
            usage.details.push(WebDetail {
                label: clip_text(&label, 60),
                value: clip_text(value, 80),
            });
        }
    }

    usage
}

fn parse_web_fields(body: &str) -> ParsedWebFields {
    let scanner_status = SCANNER_STATUS_RE
        .captures(body)
        .and_then(|captures| captures.get(1))
        .map(|matched| clean_html_text(matched.as_str()))
        .filter(|text| !text.is_empty());

    let raw_fields = extract_web_fields(body);

    let mut firmware = None;
    let mut mac_address = None;
    let mut paper_trays: Vec<WebPaperTray> = Vec::new();
    let mut tray_indexes: HashMap<String, usize> = HashMap::new();
    let mut details: Vec<WebDetail> = Vec::new();
    let mut part_numbers: HashMap<String, String> = HashMap::new();

    for field in raw_fields {
        let key_lower = field.key.to_ascii_lowercase();
        let group = field.group.unwrap_or_default();
        let group_lower = group.to_ascii_lowercase();
        let tray_group = ["tray", "cassette", "feeder", "bin", "drawer"]
            .iter()
            .any(|word| group_lower.contains(word));

        if tray_group
            && (key_lower.contains("paper")
                || key_lower.contains("media")
                || key_lower.contains("remaining"))
        {
            let tray_name = if group.is_empty() {
                "tray".to_string()
            } else {
                group.clone()
            };
            let index = match tray_indexes.get(&tray_name) {
                Some(index) => *index,
                None => {
                    let index = paper_trays.len();
                    paper_trays.push(WebPaperTray {
                        name: if group.is_empty() {
                            None
                        } else {
                            Some(clip_text(&group, 60))
                        },
                        size: None,
                        media_type: None,
                        remaining: None,
                    });
                    tray_indexes.insert(tray_name, index);
                    index
                }
            };
            let tray = &mut paper_trays[index];
            let value = non_empty(Some(field.value.clone())).map(|text| clip_text(&text, 80));
            if key_lower.contains("size") {
                tray.size = value;
            } else if key_lower.contains("type") {
                tray.media_type = value;
            } else if key_lower.contains("remaining") || key_lower.contains("level") {
                tray.remaining = value;
            }
            continue;
        }

        if let Some(color) = normalize_color(&field.key) {
            let value = field.value.trim();
            if color != "maintenance" && !value.is_empty() {
                part_numbers
                    .entry(color)
                    .or_insert_with(|| clip_text(value, 60));
                continue;
            }
        }

        let value = field.value.trim();
        if value.is_empty() {
            continue;
        }

        match key_lower.as_str() {
            "firmware" => firmware = Some(clip_text(value, 60)),
            "network mac address" => mac_address = Some(clip_text(value, 40)),
            _ => {
                if details.len() >= 12 {
                    continue;
                }
                let label = if group.is_empty() {
                    field.key.clone()
                } else {
                    format!("{group}: {}", field.key)
                };
                if details
                    .iter()
                    .any(|item| item.label.eq_ignore_ascii_case(&label))
                {
                    continue;
                }
                details.push(WebDetail {
                    label: clip_text(&label, 60),
                    value: clip_text(value, 120),
                });
            }
        }
    }

    ParsedWebFields {
        scanner_status,
        firmware,
        mac_address,
        paper_trays,
        details,
        part_numbers,
    }
}

fn parse_epson_supplies(body: &str) -> Vec<PrinterSupply> {
    let Some(section) = INK_SECTION_RE
        .captures(body)
        .and_then(|captures| captures.get(1))
    else {
        return Vec::new();
    };

    let mut supplies = Vec::new();
    for item in LIST_ITEM_RE.captures_iter(section.as_str()) {
        let Some(item) = item.get(1) else {
            continue;
        };
        let item_text = item.as_str();
        let label = COLOR_NAME_RE
            .captures(item_text)
            .and_then(|captures| captures.get(1))
            .map(|matched| clean_html_text(matched.as_str()))
            .filter(|text| !text.is_empty());
        let Some(label) = label else {
            continue;
        };
        let percent = GRADIENT_RE
            .captures(item_text)
            .and_then(|captures| captures.get(1))
            .and_then(|matched| parse_gradient_percent(matched.as_str()));
        let color = normalize_color(&label);

        supplies.push(PrinterSupply {
            color,
            label: Some(label.clone()),
            name: Some(label),
            part_number: None,
            percent,
            level: None,
            max_capacity: None,
            unit: percent.map(|_| "percent".to_string()),
            source: "web".to_string(),
        });
    }

    supplies
}

fn parse_gradient_percent(gradient: &str) -> Option<u8> {
    let numbers: Vec<f64> = PERCENT_RE
        .captures_iter(gradient)
        .filter_map(|captures| captures.get(1)?.as_str().parse::<f64>().ok())
        .collect();
    let first = *numbers.first()?;
    let fill = if numbers.len() >= 2 && (first - 0.0).abs() < 0.01 {
        numbers[1]
    } else {
        first
    };
    Some(fill.round().clamp(0.0, 100.0) as u8)
}

fn clean_field_label(raw: &str) -> String {
    clean_html_text(raw)
        .trim_end_matches(':')
        .trim()
        .to_string()
}

fn clean_html_text(raw: &str) -> String {
    let stripped = HTML_TAG_RE.replace_all(raw, " ");
    let decoded = stripped
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    let cleaned: String = decoded
        .chars()
        .map(|character| if character.is_control() { ' ' } else { character })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}
