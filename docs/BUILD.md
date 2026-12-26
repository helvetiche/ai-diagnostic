# Loupe AI build plan

Status: draft. This file is the working contract for what gets built, in what
order. Update it before starting a new screen. Nothing here overrides
[DESIGN.md](DESIGN.md); it only lists scope.

Target for the first pass: the M0 slice from [BRAINSTORM.md](BRAINSTORM.md).
1 domain (performance), read-only probes, tech mode, no fixes. The Ask AI
action slice is separate in section 13.

## Platform scope

- Windows only. No macOS or Linux paths, no `cfg` branching. Rust code may use the
  Windows counters directly.

## Ground rules

- Build one screen at a time, only after it is listed here and approved.
- No backend yet. All probe output is fixture data and labeled as demo on screen.
- No probe, action, or number may look real if it is not.
- Add a shadcn component only when the screen being built needs it.
- Every screen ships empty, loading, and error states.
- Every new token goes into `src/index.css` first, never a one-off class.

## Screens

Order matters. Each screen is usable on its own before the next one starts.

### 1. App shell

The frame every screen sits in.

- Single window with a left rail. The rail starts with one item: Resource Graph.
- Rail: wordmark, one nav item, no icons on the right, no collapse until there
  is a second item.
- Header: wordmark, current machine label, mode switch (Employee / Tech).
- Mode switch is a segmented control, not a dropdown.
- Main region is a centered column, max width around 880px, page padding 24 to 32.
- Footer holds the privacy line: "Nothing leaves this PC unless you click Export."
- No navigation chrome until there is a second destination.

### 2. Home, symptom picker

The entry point. One question on screen: "What is happening?"

- Five choices with Phosphor icons: Slow, Won't connect, Crashing, Can't log in,
  Something else.
- Each choice is a tonal card, no border, square corners, hover lifts tone.
- Only Slow is wired in M0. The others are visible and marked "Coming next",
  disabled with a tooltip reason.
- Secondary action: "Run full scan" in tech mode only.
- Machine identity line: hostname, user, Windows build, elevation state.

### 3. Scan in progress

Shows what is running and lets the tech cancel.

- Probe name, domain, elapsed time, and a thin progress bar.
- Completed probes collapse into a short list. Failed probes stay visible.
- Cancel stops the run and keeps partial results, marked as partial.
- No spinner-only state. The list is the progress.
- Duration and timings come from fixtures, labeled as demo.

### 4. Findings, tech mode

The ranked differential diagnosis. This is the product.

- Sorted by severity, then confidence. Each row: severity mark, title, one-line
  summary, confidence, and rule id in mono.
- Rows are separated by a single hairline, never boxed cards.
- Above the list: a one-line run summary (probes run, failures, duration).
- Filter chips: All, Critical, Warning, Info. Multi-select is out of scope.
- Empty state says no rule fired and shows what would raise coverage.

### 5. Finding detail

Evidence for and against, plus the recommendation.

- Header: title, severity, confidence, rule id.
- Plain-language summary, then "Why this fired" with the rule's inputs.
- Evidence list grouped by probe. Values in mono, copyable.
- Related findings as links, no borders.
- Recommendation block: steps, risk tier, reversible flag.
- M0 shows steps only. No action buttons on this screen until the remediation
  framework exists. Ask AI actions are separate in section 13.

### 6. Employee mode

The same findings, simplified.

- One sentence per finding, one next step.
- Three states only: good, needs attention, needs a tech.
- No confidence numbers, rule ids, or raw evidence.
- Toggling modes keeps the same run, no rescan.

### 7. Thermal monitor

Live CPU and GPU temperatures, built as a real-data screen.

- Dedicated Thermals destination plus a compact thermal summary on Resource
  Graph. Both read the same Rust sample stream.
- CPU sensors are tiered. ACPI thermal zones are the honest fallback. When the
  separately installed PawnIO driver is present, use Intel package/core MSRs or
  AMD Tctl/Tdie SMN instead, and say so on screen.
- GPU sensors use NVML for NVIDIA and ADL for AMD. An adapter with no public
  temperature API is listed with an unavailable state, never an invented number.
- Every reading names its source. The screen includes a sensor-access panel with
  the active method, PawnIO version, and fallback reason.
- Installing PawnIO while the app is open must be recoverable with "Check again";
  no restart.
- 2 s cadence, 10 minute in-memory history. Pauses with the resource sampler.
- PawnIO modules are bundled with their LGPL notice. The driver is not embedded
  in the app. The Windows installer may offer the official driver as an explicit
  optional prerequisite.

### 8. Power monitor

Uptime, shutdowns, restarts, and unexpected stops, built as a real-data screen
with four internal tabs.

- Dedicated Power destination. Separate tabs keep planned stops apart from
  faults: Uptime, Shutdowns, Restarts, Power offs.
- Read the live Windows System log on demand through the native Event Log API.
  Query event IDs 13, 41, 1001, 1074, 6006, and 6008. No local history is stored
  in this pass.
- Planned shutdown and restart come from event 1074 (`param5` is `power off` or
  `restart`). Merge requests of the same type within 10 seconds, then match each
  clean stop to the latest request before it within 60 minutes.
- A request without a clean stop stays visible as unconfirmed. A clean stop with
  no request is listed separately and never labeled as a shutdown or restart
  when the log does not say which one it was.
- Unexpected stop comes from Kernel-Power 41 plus Event Log 6008. Pair them at
  the next boot. The 6008 binary field carries the previous stop as a local
  SYSTEMTIME; show it as approximate. If it is missing, show the 41 event time as
  a next-boot time, not as the stop time.
- A non-zero `BugcheckCode` on event 41, or a stop-code report from event 1001,
  classifies the record as a Windows stop error. Power-button and sleep fields
  from event 41 are shown as facts, never turned into a cause.
- Uptime uses the wall clock since boot, which includes sleep. Active time uses
  `QueryUnbiasedInterruptTime` and excludes sleep. Show both, plus the
  difference as sleep time.
- Show Fast Startup state and its caveat. A hybrid shutdown can make uptime look
  longer than the time since physical power-on, so stop events are the source for
  power-off timing. A hybrid shutdown also hibernates the kernel session instead
  of stopping services, so it can skip the event 13 and 6006 clean-stop records.
  Never treat a shutdown request without a clean stop as a fault on its own.
- Show System log coverage: retained record count, file size, oldest record time,
  and a warning when earlier records are missing. Mark the 500-event query cap.
  Never imply the retained log is complete when it is not.
- Every record lists its Windows evidence: provider, event ID, record ID, and
  event time. Missing or approximate times are labeled in place.

## PawnIO installation and packaging

Current state: Loupe AI bundles the signed LGPL sensor modules, but not the PawnIO
driver. Users install the driver separately. The in-app Sensor access panel
shows whether it is installed and keeps the official link copyable. "Check again"
re-detects sensors without restarting.

A machine with no PawnIO driver and no readable ACPI thermal zone has no CPU
temperature. That is an honest unavailable state, not a bug. GPU temperatures do
not require PawnIO; they depend on the NVIDIA or AMD graphics driver.

### Decision

Add PawnIO as an explicit optional component in the Windows installer wizard.
Do not install a kernel driver silently on first app launch.

- Internal or fleet builds: default the checkbox to checked.
- Public builds: default it to unchecked, with a clear explanation.
- If the user skips it, or the driver install fails, Loupe AI still installs.
  CPU temperature stays unavailable when ACPI cannot provide a zone.
- Keep the in-app install and recheck path so users can add it later.

### Wizard behavior

- Label the option "CPU temperature sensors (recommended)" and say that PawnIO
  adds Intel package/core or AMD Tdie readings.
- State that GPU temperatures do not need it.
- Detect an existing PawnIO install first and skip it rather than downgrade.
- Run the official PawnIO installer from the elevated, per-machine installer.
  The known silent flags are `-install -silent`; verify them against the pinned
  release before shipping.
- Verify the installer signature or hash before running it.
- Treat exit code 0 as success. Handle 3010 as installed with restart required
  if the pinned installer uses it. Any other code should leave the app installed
  and show the manual download link.
- Do not remove PawnIO when Loupe AI is uninstalled. It is a shared driver and
  other tools may use it.

### Technical route

Tauri's stock NSIS hooks can run an install action, but they do not add a wizard
page. A real checkbox page needs a custom NSIS template using `nsDialogs`.
Set the NSIS install mode to per-machine because the driver needs administrator
access. The app manifest already requires administrator access at runtime.

Use the official installer, never a copied `.sys` file. Pin one PawnIO version
in the build, record its hash, and keep it matched with the bundled modules.

An in-app install action is the fallback for users who skip the wizard. It
should use the same verified installer or open the official download page.

### Licensing and security

PawnIO is GPL-2.0-or-later with a special exception. The sensor modules are
LGPL-2.1-or-later. Redistributing the official installer brings GPL obligations,
including license and source availability. Confirm redistribution with the
PawnIO author if Loupe AI is proprietary or commercial. The current
`src-tauri/resources/pawnio/NOTICE.md` covers the modules only; add a driver
notice and the GPL text when the driver installer is packaged.

Kernel driver installation may trigger antivirus, SmartScreen, or EDR prompts.
The wizard must make the install explicit and keep a manual fallback. Do not
auto-update the driver without asking.

### Acceptance checks

- Clean VM without PawnIO: skipping the checkbox installs Loupe AI; CPU shows
  unavailable when there is no ACPI zone.
- Clean VM without PawnIO: checking the box installs the driver and the first
  sample uses Intel MSR or AMD SMN.
- Existing PawnIO install is detected and not downgraded.
- Installer failure still leaves a working Loupe AI install with a download link.
- Uninstalling Loupe AI leaves PawnIO installed.
- The driver notice, GPL text, and source link ship with the installer.

### 9. Configure

System configuration, starting with Windows power plans.

- Dedicated Configure destination. First slice reads the installed Windows power
  schemes through `powercfg`, shows the active plan, and lets the tech switch the
  active scheme with confirmation. Later slices can add timeouts, Fast Startup,
  display, and startup-app controls.
- Every change is applied through the native tool and re-read to confirm. Failures
  show the Windows error and leave the previous plan active.
- Demo data is not used; values come from the OS.

### 10. Connection

Device catalog plus phone file transfer.

- The catalog stores devices by IPv4 address with a label, category, model,
  serial, location, and an optional previous address. It merges printers found
  on this PC and pings every entry every second with a four-echo burst, so the
  screen shows packet loss, jitter, and RTT instead of a single round trip.
- The top of the Connection screen shows quick stats from that ping stream:
  tracked devices, online and offline counts, degraded count, and the average
  RTT of reachable devices, each with a segmented progress bar. A toolbar
  searches IP, name, model, and serial, while a filter dropdown shows per-status
  and per-category counts, filters by status or category, and sorts by IP,
  name, status, or ping.
- Printer entries can create a Standard TCP/IP port and queue with an installed
  driver. The port is bound to the exact address the tech entered.
- The Add device drawer has an Add Multiple mode. It widens from a quarter to
  three quarters of the screen and shows a paste box plus editable IP, name, and
  serial rows. Pasting a list such as `10.10.179.40 - WF-C5790 (INKRITE OB4)`
  fills the rows through the device-list parser, keeping parenthetical office
  names in the model. Rows whose IP already exists are highlighted and update
  the catalog entry on submit; the single form still installs a driver and
  queue.
- Phone entries carry a Share action. It opens a right-side drawer and starts a
  session immediately: the PC runs a local HTTP listener on a random port and
  shows a QR code with a random token. The phone uses its browser; no app is
  installed.
- The session length is selectable: 5 minutes by default, with 5, 10, and 15
  minute choices. Changing it updates the current session's expiry without
  changing the QR code; the phone page picks up the new deadline on its next
  poll. Closing the drawer ends the session; it also ends automatically at
  expiry or when the tech presses End.
- The session is bound to the phone entry's IPv4 address. The listener accepts
  only that peer, the QR page is unavailable to any other address, and the
  firewall rule is scoped to that remote address. A different phone cannot use
  the session even if it learns the URL.
- The session has an inbox (phone to PC) and an outbox (PC to phone). Files land
  under `Documents\Loupe AI\Transfer\session-*`. The page never lists anything
  outside those folders, never serves arbitrary paths, and never auto-opens a
  received file.
- Caps: 512 MB per upload and 2 GB per session. Plain HTTP is limited to the
  selected phone and protected by the token as well.
- The app adds one inbound firewall rule for its own executable, the session
  port, and the phone's address, and removes it when the session ends. If rule
  creation fails, the session still starts, the server still rejects other
  peers, and the drawer says the rule was not added.
- A phone entry in the catalog is not a general connection to the phone: no ADB
  and no agent. The Share drawer uses the entry only to bind the session to its
  address and label, so the app only sees the files the phone chooses to upload.

### 11. Services

Windows service inventory plus basic service control.

- Dedicated Services destination reads `Win32_Service` through WMI: name,
  display name, description, state, start mode, delayed auto start, account,
  process id, binary path, service type, and exit code. Dependency lists come
  from the service registry (`DependOnService`).
- A summary strip shows total, running, stopped, and automatic counts.
- The table supports search, one Filter panel for state and startup filters,
  sortable columns, and pagination. Selecting a row opens the service detail
  in the right-side cabinet.
- Start, stop, and restart use the Windows Service Control Manager. They are
  equal-weight action cards with a short description. Stop and restart open a
  neutral inline confirmation card, report the Windows error on failure, and
  re-read the service list after the change. Actions are disabled when the
  service state or accepted controls do not allow them.
- Startup-type changes remain out of scope for this pass.
- Missing values show `—`. A WMI failure shows the Windows error and a retry.
  No demo data.

### 12. Ask AI agent

Context-aware investigation over the machine, with a visible tool trace. Full
design in [AI-AGENT.md](AI-AGENT.md).

- Tool calling, not one-shot chat. The model plans, calls probes, reads
  evidence, and continues until it can answer or hits the budget. The read tools
  are read-only; section 13 adds proposal-only service and process actions, and
  section 14 adds one reviewed generated command.
- Every call is a step row with a formal label, state, duration, and result
  summary. The trace stays available after the answer.
- Tools read existing commands first: `logs_snapshot`, `list_services`,
  `get_processes`, `power_history`, `thermal_history`. `check_binary_signatures`
  and `battery_report` are the new probes, backed by WinVerifyTrust and
  `powercfg /batteryreport /xml`. Service and process audits combine a list read
  with one batched signature check so the model does not enumerate every row.
- `get_printer_status` reads printer identity, status, error flags, network
  configuration, counters, ink or toner, paper and output trays, covers,
  display text, languages, media paths, and Epson web status and usage page
  details from saved or installed network printers. The Rust probe speaks SNMP
  v2c for standard and Epson MIB tables and reads the unauthenticated Epson web
  status and usage pages when SNMP is disabled. A password-protected page only omits web fields; a silent
  SNMP endpoint is named, and unavailable values are never invented.
- Battery health reads the Windows battery report for design and full-charge
  capacity, cycle count, and active runtime estimates, then falls back to
  `Win32_Battery` if the report fails.
- Structured commands. `start_service`, `stop_service`, `restart_service`,
  and Configure commands are not direct tools. Section 13 gates service and
  process actions behind a confirmation card. Section 14 allows one reviewed
  PowerShell or CMD command through `run_shell_command`; it is never a general
  shell session.
- The agent reports signature, path, and account facts. It never calls a binary
  malicious and never claims a clean result proves the PC is clean.
- No raw logs reach the model. Each tool returns a digest to the provider and
  keeps the full shaped result local for `read_evidence`. Lists are aggregated,
  ordered, and counted. Every truncated result states total, returned, and
  dropped.
- `read_evidence` reopens a named slice of an earlier result. Old tool digests
  compact to a summary plus evidence id as the run grows.
- Cache static inventory per run. Label cached evidence with its capture time.
- The panel states which provider receives data and which categories are sent.
  Identifiers are redacted by default.
- Tool calling is required. A provider that rejects tools gets one labeled
  fallback without tools and no trace.
- Limits: no fixed investigation round or tool-call cap; 24k input tokens per
  request, 6k history tokens, 30 s per read tool, 120 s per provider request.
- Output tokens default to Auto: the selected model's reported cap, clamped to
  512-8192, or 4096 when the provider does not report one. A technician can pin
  a number.
- Transient provider failures retry up to 3 attempts. Read tools retry once.
  Action tools never retry automatically.
- Stop keeps completed steps and labels the answer as partial.

### 13. Ask AI actions

Service start, stop, and restart, plus process stop, proposed by the agent and
approved by the technician. Full design in [AI-AGENT.md](AI-AGENT.md), Actions.

- The model calls `service_action` or `stop_process`, which only propose. Nothing
  runs until the technician clicks the confirmation button.
- Service preflight reads `list_services` fresh, resolves the exact name or
  display name, and refuses protected services for stop or restart, non-stoppable
  services, disabled services for start, paused or transitioning services, and
  no-ops.
- Process preflight reads `get_processes` fresh and requires an exact PID. It
  refuses protected, self, missing, reused, or already-exited processes.
- The confirmation card names the target and action. The action button and Deny
  are the only choices. A progress bar shows the remaining approval time.
- On approve, the app re-reads the target and re-runs the preflight. If the state
  changed, the target disappeared, or the re-read fails, nothing runs.
- Execution uses `start_service`, `stop_service`, `restart_service`, or
  `terminate_process`. The app re-reads the target and reports the verified
  state.
- The Processes screen has a row stop button that uses the same
  `terminate_process` command. Protected rows are disabled.
- Deny, a 2 minute timeout, closing the panel, or changing conversation cancels
  the proposal and changes nothing. The model is told.
- Every decision, refusal, and result appends one JSON object to
  `%LOCALAPPDATA%\Loupe AI\actions.jsonl`.
- Limits: 3 action tool calls per run, 180 s per action tool, 120 s per
  confirmation.
- No PC restart, shutdown, or driver install. Registry writes need the explicit
  registry setting. File deletion is allowed only inside a reviewed generated
  command, never as a hidden preflight.
- Other Configure actions follow in a later slice with the same proposal and
  confirmation pattern.

### 14. Ask AI generated commands

One model-authored PowerShell or CMD command for a direct technician request,
reviewed before it runs. With auto mode off, it is shown in full and approved.
With auto mode on, a reviewed command runs directly.

- The model calls `run_shell_command` with one shell, one command, and a short
  purpose. It is a fallback for changes that no structured action covers.
- The Rust review returns a risk level and safety warnings, or blocks the
  command. Blocked categories include disk format and partitioning, boot
  configuration, shadow-copy and backup deletion, event-log clearing, service
  and process control, scheduled tasks, account changes, Defender and firewall
  changes, encoded or downloaded execution, driver installation, network resets,
  restart and shutdown, and deletion of protected Windows paths.
- Registry reads are always available. Registry writes are off by default and
  allowed only when the explicit `allowRegistry` setting is on. The setting does
  not remove any other block.
- Opening an app with `Start-Process` or `start` is allowed. `-Wait`,
  `Wait-Process`, `/wait`, `-Verb RunAs`, `-Credential`, and `-WindowStyle Hidden`
  are refused.
- With auto mode off, the confirmation card shows the exact command in a mono
  block with a copy control, the risks, and the administrator context. It
  focuses Deny.
- Auto mode runs a reviewed generated command without a card. Blocked commands
  never run. The review, fresh-state checks, timeout, and audit log still apply.
- On approve, or immediately in auto mode, the app revalidates the command and
  runs it with a 5 to 120 second timeout. It captures stdout and stderr, caps
  the output, and kills the process tree on timeout.
- The digest sent to the model is truncated and redacted. The full shaped output
  stays local in `read_evidence`. Every blocked, denied, cancelled, failed, and
  completed command appends to `%LOCALAPPDATA%\Loupe AI\actions.jsonl`.
- A command already sent to Windows is not rolled back by Stop or by closing the
  panel. The result is not retried automatically.

Limits: 3 action calls per run, 5 to 120 s per command, 300 s per tool call
including approval when needed, 4000 characters per command, and one command
per proposal.

## Screens explicitly out of scope for this pass

- Export and evidence pack (M2)
- Generic fix engine with dry-run and rollback (M3)
- Baseline and diff (M5)
- History, settings, onboarding, update flow
- AI actions beyond service start, stop, restart, process stop, and one reviewed generated
  shell command

## Data shapes to settle before screen 4

- `Probe`: id, label, domain, requiresAdmin, timeout
- `Evidence`: id, probeId, label, value, observedAt
- `Finding`: id, ruleId, severity, confidence, title, summary, evidenceIds,
  relatedIds, symptomTags
- `Recommendation`: findingId, steps, riskTier, reversible

Types land in `src/types/` when the first screen that reads them is built.
Fixtures land in `src/fixtures/` and are imported by the scan screen only.

## Motion budget

- Mode switch and filter chips: 120ms crossfade.
- Screen change: 180ms fade plus 4px rise, no slide.
- Progress bar width: linear, matched to the fixture timeline.
- Detail panel: 180ms expand, no bounce.
- Nothing loops except the active probe bar while a scan runs.

## Definition of done per screen

- `npm run check` and `npm run build` pass.
- Keyboard path works end to end, focus ring visible.
- Empty, loading, and error states reachable and reviewed.
- Light and dark both checked at 1440 and 1024 wide.
- No border added anywhere outside the three allowed cases.
- Demo data labeled on screen.

## Open questions blocking the build

1. Does the first pass run against fixture data only, or should the Tauri Rust
   side return real performance counters now? Resolved for Resource Graph: real counters from sysinfo (GetSystemTimes,
   GlobalMemoryStatusEx, GetDiskFreeSpaceEx, GetIfTable2). Other screens still
   use fixtures.
2. Home start: does the user pick a symptom first, or does the app land on a
   prepared scan the tech triggers?
3. Is the machine identity line real (from Tauri) or fixture for this pass?
