# Troubleshooting plan

Status: draft. Working plan for the service-desk troubleshooting features.
First slice: detect and connect a printer by IP. Nothing here overrides
[DESIGN.md](DESIGN.md); scope moves into [BUILD.md](BUILD.md) once approved.

## The desk's recurring tasks

| # | What the desk does today                          | Loupe AI feature                                       | Shared with               |
| - | ------------------------------------------------- | ----------------------------------------------------- | ------------------------- |
| 1 | Detect and connect a printer by IP                | Printers screen (first slice)                         | ICMP, TCP probe, SNMP, Windows print APIs |
| 2 | Troubleshoot slow network                         | Network screen: latency, loss, link, DNS timing       | ICMP sampler, adapter info |
| 3 | Check whether the network is static or dynamic    | Posture finding: DHCP disabled on a managed adapter   | adapter info              |
| 4 | Check an IP by pinging                            | Ping tool inside the Network screen                    | ICMP                      |
| 5 | ...                                               | backlog                                               |                           |

Policy note: employee PCs must stay dynamic. Printers are the opposite and are
static by design. Loupe AI should state that distinction instead of applying one
rule everywhere.

## Shared network primitives

Build these once on the Rust side and reuse them across every item. All are
read-only, cheap, cancellable, and timeout-bounded. They return structured
data, never formatted strings.

- `ping(host)`: ICMP echo. Reachable, RTT, TTL. Windows `IcmpSendEcho2`.
- `tcpProbe(host, ports, timeout)`: concurrent connect checks.
- `udpProbe(host, port, payload)`: SNMP transit.
- `adapterInventory()`: `GetAdaptersAddresses`. Addresses, prefix, gateway,
  DHCP enabled, DNS servers, link speed.
- `arpLookup(ip)`: MAC address via `SendARP`.
- `snmpGet(host, community, oids)`: minimal v1/v2c client.

## Slice 1: Printer detect and connect

### Goal

A tech opens the Printers screen, picks the printer by location (or types an
IP), sees what the device is and whether it is already connected, and connects
it with one confirmed action that verifies itself and can be rolled back.

### Printer catalog

The internal deployment ships with a catalog of known printers. It is the
default entry point; IP entry and subnet scan are fallbacks. RCS Plaridel
startup data:

| IP            | Model    | Location              | Notes                  |
| ------------- | -------- | --------------------- | ---------------------- |
| 10.10.179.35  | WF-C5890 | WHD OB4               |                        |
| 10.10.179.40  | WF-C5790 | INKRITE OB4           |                        |
| 10.10.179.41  | WF-C5790 | RODZCOM OB4           |                        |
| 10.10.179.42  | L5190    | QFSD OFFICE           |                        |
| 10.10.179.43  | L5190    | PRD                   |                        |
| 10.10.179.45  | WF-C5790 | HCD                   |                        |
| 10.10.179.46  | L5190    | EHS OFFICE            |                        |
| 10.10.179.47  | L14150   | EMD OFFICE            |                        |
| 10.10.179.48  | L5190    | SCADA                 |                        |
| 10.10.179.50  | L5290    | BLAST BOOTH           | Serial X8H5078910      |
| 10.10.179.53  | L1455    | Project Team          |                        |
| 10.10.179.56  | WF-C5790 | TOD                   | Moved from .44         |
| 10.10.179.60  | WF-C5790 | RODZCOM WHD Annex     |                        |
| 10.10.179.61  | WF-C5790 | RODZCOM QFD Annex     |                        |
| 10.10.179.63  | L14150   | EHS                   |                        |
| 10.10.179.156 | L5190    | NMIS OFFICE           | Moved from .49         |

Proposed shape:

```toml
[[printers]]
ip = "10.10.179.40"
model = "WF-C5790"
label = "INKRITE OB4"

[[printers]]
ip = "10.10.179.50"
model = "L5290"
label = "BLAST BOOTH"
serial = "X8H5078910"

[[printers]]
ip = "10.10.179.56"
model = "WF-C5790"
label = "TOD"
previousIp = "10.10.179.44"
```

Rules for the catalog:

- It is the source of truth for location and expected model. The live probe is
  the source of truth for reachability.
- A catalog entry whose SNMP model does not match is flagged, never silently
  trusted.
- Old IPs are kept as history. Probing them tells the desk whether the address
  was recycled by another device.
- It is editable, either as a config file or through the Connection screen.
  Start with the file, add the editor UI when the printer page needs it.
- This is internal addressing. If the repo is ever shared outside the company,
  the catalog moves to a local config or gets redacted.

### Flow

1. Entry. Printers screen. Catalog grouped by location, searchable by model,
   location, or IP. Type an IP or scan the subnet for anything not listed.
2. Detect. Read-only probe of the IP.
3. Identify. Model, name, status, open ports, MAC, existing Windows state,
   catalog match.
4. Plan. Build the connect plan: port name, driver, queue name. Show the
   exact changes.
5. Confirm. Check elevation state. Show the dry-run.
6. Connect. Apply, then verify.
7. Report. Success with evidence, or failure with the Windows error and a
   rollback.

### Detection probe

| Check           | How                          | Why                                          |
| --------------- | ---------------------------- | -------------------------------------------- |
| Reachable       | ICMP                         | Wrong IP, wrong VLAN, or printer powered off  |
| ARP / MAC       | `SendARP`                    | IP conflict, or the host is not a printer     |
| Port 9100       | TCP                          | RAW printing works                           |
| Port 631        | TCP                          | IPP, usually the modern route                |
| Port 515        | TCP                          | LPD                                          |
| Port 80 / 443   | TCP                          | Embedded web UI exists                       |
| SNMP 161        | UDP GET                      | Model, name, serial, status                  |
| Installed state | `EnumPorts` / `EnumPrinters` | Already connected? Half-installed? Duplicate? |
| Catalog match   | SNMP model vs catalog        | Stale entry or wrong IP                      |

SNMP OIDs: `sysDescr` 1.3.6.1.2.1.1.1.0, `sysName` 1.3.6.1.2.1.1.5.0,
`hrDeviceDescr` 1.3.6.1.2.1.25.3.2.1.3.1. Community defaults to `public` and
is editable in Configure.

Subnet scan: read the local adapters, default to each private /24, probe
concurrently with a short timeout, and stream results as they arrive. Its job
is two things: find a printer whose IP is unknown, and reconcile the catalog
(known but silent, responding but unlisted).

### Findings

Rules are deterministic and cite evidence, using the same `Finding` shape as
the rest of the app.

- **PRN-101 Unreachable**: no ping, no ARP. Suspect wrong IP, subnet, VLAN,
  or the printer is off.
- **PRN-102 Reachable but no print port open**: firewall, print service off,
  or the device is not a printer.
- **PRN-103 TCP/IP port exists but no queue**: half-installed. Repair instead
  of reinstalling.
- **PRN-104 Queue already exists on a different IP**: duplicate. Offer to
  repoint.
- **PRN-105 IPP available**: recommend the IPP class driver before a vendor
  driver.
- **PRN-106 MAC changed or not a printer**: IP conflict. Recommend a static
  IP or reservation.
- **PRN-107 No usable driver**: list installed drivers and the vendor page.
- **PRN-108 Catalog mismatch**: the device at a catalog IP reports another
  model than expected.
- **PRN-109 Catalog IP silent**: a known printer does not answer.
- **PRN-110 Unknown printer**: print ports open on the subnet but not in the
  catalog.
- **PRN-111 Old IP reused**: a former printer address now answers with
  another MAC.

### Connect action

Follows the Action contract from the architecture spine.

- `requiresAdmin: true`.
- `dryRun()`: exact change list, for example create port `IP_10.10.179.40`,
  add driver `X`, create queue `WF-C5790 (INKRITE OB4)`.
- `apply()`: create the TCP/IP port, add the driver if missing, create the
  queue.
- `verify()`: re-read Windows state, re-probe the print port, optionally
  print a test page.
- `rollback()`: remove only what this action created, queue first, then
  port. Never remove a shared driver.
- Audit entry with before and after state.

Driver strategy, in order:

1. Installed driver whose name matches the SNMP model.
2. IPP class driver when 631 is open (also works under Windows Protected
   Print Mode).
3. Another inbox driver (PS class, PCL).
4. Nothing: show installed drivers plus a vendor download link.

Implementation route, to settle during the build:

- Preferred: native `winspool.drv` through the `windows` crate. `XcvDataW`
  to add the Standard TCP/IP port, `AddPrinterDriverExW`, `AddPrinterW`.
- Pragmatic fallback: fixed PowerShell cmdlets (`Add-PrinterPort`,
  `Add-PrinterDriver`, `Add-Printer`) behind one typed action. No user text
  is ever interpolated. The IP is parsed and reformatted by Rust before use.

### UI

- `src/screens/Connection.tsx`: the Connection destination, home for printer
  and network tools.
- `src/components/PrinterCatalogSection.tsx`
- `src/hooks/usePrinterProbe.ts`
- `src/types/printer.ts`
- Reuses Panel, Reading, StatusMark, StateView, Disclosure.
- Catalog rows show a live status mark: reachable, already connected,
  unreachable, mismatch.
- States: empty, scanning (a list of checks, not a spinner), results, needs
  admin, confirm, connecting, success, failure with rollback.
- Tech mode sees evidence and timings. Employee mode sees one sentence and
  one next step.

### Windows quirks to plan for

- Point and Print restrictions can block drivers from a print server. Local
  TCP/IP ports avoid most of that.
- Driver installation needs admin and can trigger UAC.
- Windows Protected Print Mode (Windows 11 24H2+) only allows IPP-style
  drivers.
- ARM64 machines need ARM64 drivers.
- Per-machine queue is the default. Per-user is possible if the desk wants
  it.

### Acceptance checks

- Reachable printer with 9100 and no existing port: detect, connect, verify,
  test page.
- Unreachable IP: clear finding, connect is not offered.
- Port exists but queue is missing: repair path works.
- Wrong driver: rollback leaves no port or queue behind.
- No admin: detection works, connect explains the requirement.
- Non-printer host on the IP: warning, connect disabled.
- Catalog entry whose IP is silent: shown as unavailable, not as a crash.
- Unknown printer found by scan: shown as an unlisted device.
- Catalog model differs from the SNMP model: mismatch finding, connect still
  possible after the tech acknowledges it.

## Later slices

### Network screen (items 2, 3, 4)

- Ping tool with history: item 4.
- Latency and loss sampler against the gateway and a resolver: item 2.
- Adapter inventory with DHCP or static per adapter. Static on a managed
  domain PC is a warning: item 3.
- Link speed and duplex mismatch, Wi-Fi signal, DNS resolution timing:
  item 2.
- Example findings: NET-101 static IP on a managed adapter, NET-201 packet
  loss over 2%, NET-202 DNS resolution slow, NET-203 link at 100 Mbit on a
  gigabit network.

## Open questions

1. Do techs have local admin on employee machines, or do they run as another
   user?
2. Driver policy: installed and inbox drivers only, or may Loupe AI download
   vendor drivers?
3. Queue scope: per-machine for all users, or per-user?
4. Queue naming convention. Proposal: `WF-C5790 (INKRITE OB4)`.
5. Test page automatically after connect, or a button?
6. Which Windows versions must be supported?
7. Catalog maintenance: hand-edited TOML, or editable in Connection too?
