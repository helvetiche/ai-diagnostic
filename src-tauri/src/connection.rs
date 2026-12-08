use std::io;
use std::mem::size_of;

use serde::Serialize;
use windows::Win32::NetworkManagement::IpHelper::{
    IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY,
};

const PING_TIMEOUT_MS: u32 = 1000;
const PING_PAYLOAD: [u8; 32] = [0x61; 32];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PingReply {
    ip: String,
    reachable: bool,
    rtt_ms: Option<u32>,
    ttl: Option<u8>,
    status: String,
}

fn parse_ipv4(value: &str) -> Option<[u8; 4]> {
    let mut octets = [0u8; 4];
    let mut parts = value.split('.');

    for octet in &mut octets {
        *octet = parts.next()?.parse().ok()?;
    }

    if parts.next().is_some() {
        return None;
    }

    Some(octets)
}

/// One ICMP echo using the Windows IP Helper API.
///
/// `IcmpSendEcho` is blocking and can wait up to the timeout, so the command
/// pushes it to the blocking thread pool instead of Tauri's main thread.
#[tauri::command]
pub async fn ping_host(ip: String) -> Result<PingReply, String> {
    tauri::async_runtime::spawn_blocking(move || ping(&ip))
        .await
        .map_err(|error| format!("Ping task failed: {error}"))?
}

fn ping(ip: &str) -> Result<PingReply, String> {
    let octets = parse_ipv4(ip).ok_or_else(|| format!("{ip} is not a valid IPv4 address"))?;
    // The ICMP API wants the address in network byte order. On Windows
    // (little-endian) the native byte order of the octets is exactly that.
    let destination = u32::from_ne_bytes(octets);

    unsafe {
        let handle = IcmpCreateFile().map_err(|error| error.to_string())?;
        // u64 words keep the reply buffer 8-byte aligned for ICMP_ECHO_REPLY.
        let mut reply_buffer = [0u64; 32];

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
        let send_error = (replies == 0).then(io::Error::last_os_error);
        let _ = IcmpCloseHandle(handle);

        if replies == 0 {
            return Ok(PingReply {
                ip: ip.to_string(),
                reachable: false,
                rtt_ms: None,
                ttl: None,
                status: send_error
                    .map(|error| error.to_string())
                    .unwrap_or_else(|| "No reply".to_string()),
            });
        }

        let reply = &*(reply_buffer.as_ptr().cast::<ICMP_ECHO_REPLY>());
        let ok = reply.Status == 0;

        Ok(PingReply {
            ip: ip.to_string(),
            reachable: ok,
            rtt_ms: ok.then_some(reply.RoundTripTime),
            ttl: ok.then_some(reply.Options.Ttl),
            status: if ok {
                "Replied".to_string()
            } else {
                io::Error::from_raw_os_error(reply.Status as i32).to_string()
            },
        })
    }
}
