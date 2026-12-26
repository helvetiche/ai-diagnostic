# Ask AI agent design

Status: draft. This defines the context-aware investigation agent that replaces the
current single-shot chat. Nothing here overrides [DESIGN.md](DESIGN.md); it adds
behavior and scope.

## Intent

A technician asks about this PC: its hardware, its health, or its security
posture. The agent investigates with read-only Windows probes, shows every step,
and returns a short summary tied to evidence.

When the technician explicitly asks for a change, the agent may propose a
service start, stop, or restart, a process stop, or one PowerShell or CMD
command. With auto mode off, it never runs one without a confirmation card and
a click. With auto mode on, reviewed actions and commands run directly. Blocked
commands never run.

It is a chain, not one prompt. The model decides which probe to run next, reads
the result, and continues until it can answer or hits a limit.

Example requests:

- "What is my battery health?"
- "What are the specs of this PC?"
- "Is anything malicious in my services?"
- "Is anything malicious in my processes?"
- "Review my PC logs."
- "Restart the Print Spooler service."
- "Clear the temp files on this PC."

## Non-goals

- No silent fixes or system changes. The agent may propose a service start,
  stop, or restart, a process stop, or one generated shell command. With auto
  mode off, the technician must approve it before anything runs. With auto mode
  on, reviewed actions run directly. The review and the local audit log still
  apply.
- No PC restart, shutdown, driver install, account change, or security-disable
  command in this pass. Registry writes are off by default and allowed only when
  the explicit `allowRegistry` setting is on. File deletion is allowed only
  inside a reviewed generated command and is blocked for protected Windows
  paths.
- No unattended shell session. A command is one proposal, one review, and one
  bounded run. It is not a terminal, a background job, or a fix engine.
- No cloud scanning, hash reputation service, or VirusTotal lookup.
- No malware verdicts from heuristics. The agent reports signature and path
  facts, then states the limit of those facts.

## Principles

1. **Evidence before prose.** Every machine-specific claim points to a step and
   a value. General explanation is allowed but labeled as general.
2. **Steps are the interface.** The technician must see what the agent read
   before reading the conclusion.
3. **Read-mostly.** Read tools only call read commands. Action tools only
   propose; with auto mode off, the technician approves before execution. With
   auto mode on, reviewed actions and commands run directly.
4. **Bounded.** Fixed tools, fixed limits, and one reviewed command at a time.
   There is no free-form shell session and no background execution.
5. **Honest unknowns.** A missing sensor, a failed probe, or an unreadable path
   is reported as such, never filled in.
6. **Visible privacy.** The panel says what data leaves the PC and to which
   provider.
7. **Confirmed changes.** Every action names its exact target before it can run.
   With auto mode off, no click means no change. With auto mode on, the exact
   command is still reviewed and logged, but it may run without a card. Blocked
   commands never run.

## Architecture

```
Ask AI drawer
  └─ Agent run (TypeScript)
       ├─ context snapshot (small, redacted)
       ├─ provider turn with tool definitions
       ├─ tool registry ──invoke── existing Tauri commands
       ├─ confirmation card for proposed actions
       ├─ action executor → Windows command → state re-read
       ├─ local audit log
       ├─ step trace (real calls, durations, results)
       └─ final answer
```

The loop lives in the frontend because the step trace is UI state and the
probes already have typed hooks. Providers keep their current transports:

- OpenRouter: browser `fetch`, which allows the WebView origin.
- OpenCode and OpenCode Go: Rust `ai_chat`, which avoids CORS.

Both paths must accept tool definitions and return `tool_calls`. The Rust
command forwards the message array untouched, so assistant tool calls and tool
results round-trip as plain JSON.

## Run lifecycle

1. **Open.** Read the active screen, any selected record, the AI config, and the
   model's tool capability.
2. **Plan.** Send the system prompt, context snapshot, conversation, and tool
   definitions. The model either answers directly or requests tools.
3. **Act.** For each read tool call, show a step row, validate arguments, run
   the handler, record the result, and append the tool message. For an action
   tool, validate the target. With auto mode off, show the confirmation card and
   wait. With auto mode on, run it directly.
4. **Continue.** Repeat until the model answers, the budget runs out, or the
   technician stops the run.
5. **Summarize.** Return a short answer, a limitations line, and one next check
   when useful.
6. **Retain.** Keep the messages and trace in the conversation, and persist the
   tabs, messages, titles, and active tab locally across restarts.

## Actions

The action set is service start, stop, and restart, process stop, and one
generated shell command. The agent only proposes them; the app handles the card
when needed or the direct execution in auto mode.

Flow:

1. The model calls `service_action` only after a direct technician request.
2. The tool reads the service list fresh and matches the exact name or display
   name. Ambiguous matches return the candidates; nothing is proposed.
3. The preflight refuses a protected service for stop or restart, a service
   Windows marks non-stoppable, a disabled service for start, a paused or
   transitioning service, and a no-op such as starting a service that is
   already running. These return a skipped step with a reason; no confirmation
   card appears. A missing or ambiguous name fails the step so the model can
   retry with an exact name.
4. Otherwise the tool builds a proposal with the exact service, action, current
   state, effect, risk, and reversal.
5. With auto mode off, the panel shows the confirmation card with the action
   title and two choices: the action button or Deny. It expires after 2 minutes.
   Closing the panel or changing conversation cancels the proposal.
6. On approve, or immediately in auto mode, the app re-reads the service and runs
   the preflight again. If the state changed, the service disappeared, or the
   re-read fails, nothing runs.
7. The app calls the existing Rust command, re-reads the service, verifies the
   expected state, and writes the action log.
8. When a card is shown, deny, timeout, or cancel means nothing ran. The model
   is told exactly that.

Process stop:

1. The model calls `stop_process` only after a direct technician request. It
   passes the exact PID from `list_processes`; the process name is optional and
   used for a fresh identity check.
2. The tool reads the process list fresh. A missing PID, a PID that now belongs
   to another name, or an already-exited process returns a skipped step.
3. System, security, service-host, and this app's own processes are refused.
   The list lives in `src/lib/processSafety.ts`.
4. Otherwise the tool builds a proposal with the process name, PID, effect, risk,
   and reversal.
5. On approve, the app re-reads the process list, rechecks the PID, name, and
   protected list, then calls `terminate_process`.
6. The app re-reads the process list and reports Exited or still running. The
   action log records the result.
7. A failed or denied process stop is never retried automatically.

Generated commands:

1. The model calls `run_shell_command` only after a direct technician request
   for a change that no structured action covers. It passes `powershell` or
   `cmd`, one command under 4000 characters, an optional purpose, and an
   optional timeout from 5 to 120 seconds. The app also passes the
   `allowRegistry` setting to the review.
2. The Rust review returns `allowed`, a risk level, and warnings. It blocks
   catastrophic and security-bypassing commands before a card appears. Registry
   writes are blocked unless `allowRegistry` is on.
3. A blocked command returns a skipped step with the reason. No card appears.
   The model can try a safer command or explain the limitation.
4. With auto mode off, the card shows the exact command in a mono block with a
   copy control, the purpose, the warnings, and the administrator context. It
   focuses Deny.
5. With auto mode on, no card appears. The app runs the reviewed command
   directly. The hard blocklist, audit log, and step trace still apply.
6. On approve, or immediately in auto mode, the app re-runs the review, then
   executes the command with a hidden console window, a 5 to 120 second
   timeout, a process-tree kill on timeout, and the user's temp folder as the
   working directory. It captures stdout and stderr up to 64 KB per stream.
7. The result reports the exit code, duration, timeout state, and output
   truncation. A non-zero exit code is a completed run, not a failed step. A
   spawn failure is a failed step.
8. Every blocked, denied, cancelled, failed, and completed command is logged
   locally. In auto mode the command and its result are in the trace and audit
   log. A command already sent to Windows is not rolled back by Stop.

Opening apps:

- `Start-Process chrome` or `Start-Process "C:\Program Files\App\app.exe"` is
  allowed. The command returns after the launch request; the app keeps running.
- If a bare name is not found, `Get-Command` or `where.exe` can locate the
  executable. The model may need one read call before it can launch the app.
- `Start-Process "https://example.com"` opens the default browser. `start` does
  the same in CMD.
- `-Wait`, `Wait-Process`, `WaitForExit()`, and `/wait` are refused so the
  command timeout cannot kill the app.
- `-Verb RunAs`, `-Credential`, and `-WindowStyle Hidden` are refused. Elevation
  and hidden launches stay out of the agent.
- A launched app does not report its own health. Use `list_processes` or the
  Process screen to confirm it is running.

Registry changes:

- Off by default. The explicit `allowRegistry` setting in AI settings turns
  registry writes on.
- Reads through `reg query`, `Get-ItemProperty`, and registry path reads stay
  available in both modes.
- When on, `reg add`, `reg delete`, `reg import`, `Set-ItemProperty`, and direct
  registry API writes are allowed. The manual card warns that the command
  changes the registry. Auto mode follows the same policy as other reviewed
  commands.
- When off, a registry write returns a skipped step with the setting name. No
  card appears.
- A registry change is high risk. The model must name the exact key and value
  and warn that the change can break Windows or apps.

Blocked categories:

- Disk format, partition, and boot configuration changes.
- Shadow copy, backup, event log, and USN journal deletion.
- Service and process control, including background jobs. These must use
  `service_action` or `stop_process`. Launching an app with `Start-Process` is
  allowed, but `-Wait`, `-Verb RunAs`, `-Credential`, and `-WindowStyle Hidden`
  are blocked.
- Registry writes and direct registry API access unless `allowRegistry` is on.
- Scheduled task changes.
- Defender, firewall, execution policy, WinRM, and audit policy changes.
- Account and local group changes.
- Encoded, decoded, or downloaded execution, remote shells, and remote file
  transfer.
- Driver and Windows feature installation.
- Network resets, route changes, and address release.
- Restart, shutdown, and Windows reset.
- Deleting protected Windows paths, whole application folders, drives, or user
  profiles.

The block list is a guardrail, not a sandbox. With auto mode off, the
technician reviews the exact command. With auto mode on, the review and audit
log are the guardrails. The command runs with the app's administrator rights.

Risk:

- Start: low.
- Restart: medium.
- Service stop: high.
- Process stop: high. Unsaved work is lost.
- App launch: medium. The app keeps running after the command returns.
- Registry change: high. It can break Windows or an app.
- Generated command: low, medium, or high from the command review. Any command
  that deletes, writes, stops, or changes state is high.

Auto mode:

- Off by default and persisted with the provider config in AI settings.
- When on, preflight-approved service and process actions and reviewed generated
  commands run immediately; no confirmation card appears.
- Blocked commands never run. Protected targets, fresh-state checks, command
  review, and the local audit log still apply. Registry writes follow the
  `allowRegistry` setting in both modes.
- With auto mode off, every action and generated command shows a card.
- The chat header shows an `AUTO` marker while it is on.

Protected services cannot be stopped or restarted by Ask AI. The core list is
RPC, DCOM, Event Log, WMI, Task Scheduler, firewall, Defender, crypto,
TrustedInstaller, group policy, user profile, DNS, and network location. The
full list lives in `src/lib/agent/actions.ts`. Starting a protected service is
allowed.

Protected processes cannot be stopped by Ask AI. The core list is System, Idle,
CSRSS, Wininit, Winlogon, Services, LSASS, SMSS, service hosts, Defender
processes, Security Health, and this app. The full list lives in
`src/lib/processSafety.ts`.

Limits:

- 3 action tool calls per run, including refused preflights.
- 180 s per service or process action tool call; 300 s for a shell command
  tool call, including approval and execution.
- 120 s for the confirmation card.
- 4000 characters and 5 to 120 s per generated command.
- One action per proposal. No chaining behind one decision and no background
  jobs.
- Every decision, refusal, and execution writes one JSON object to
  `%LOCALAPPDATA%\Loupe AI\actions.jsonl`: timestamp, run id, whether auto mode
  was on, proposal when one existed, decision, state before and after, result,
  error.
- The log is local. A log write failure is reported in the result but does not
  undo the action.

Prompt behavior:

- Actions only on a direct request. Never propose one from suspicion or log
  content. Call the action or command tool in the same turn. Do not answer with
  a proposal in prose.
- Process stop needs an exact PID. If a name matches more than one process, ask
  which PID instead of guessing.
- Never claim an action ran before the tool result. Never say a command is
  waiting for approval; the app decides whether to show the card. When the
  snapshot says auto mode is on, do not mention approval at all.
- After denial, timeout, refusal, or cancel, say nothing ran. Do not retry
  without a new request.
- Prefer a structured action over a generated command. Use
  `run_shell_command` only when no structured action covers the request.
- Generate one short command. Do not hide intent in encoded, downloaded, or
  obfuscated content. Never put secrets in a command.
- Registry writes only when the snapshot says `allowRegistry` is true. Name the
  exact key and value and warn that the change can break Windows or apps. When
  false, say registry changes are disabled in AI settings.

## Reliability and repair

- Provider calls retry transient failures up to three attempts: timeouts,
  408/409/425/429, 5xx, network errors, invalid responses, and empty replies.
  Backoff is 1.5 s, then 3 s. A permanent error such as a bad key is not retried.
- Read tools retry once on a transient WMI, PowerShell, RPC, network, or timeout
  error. Validation errors are not retried.
- Action tools are never retried automatically. A failed action is reported and
  needs a new technician request.
- A failed tool message carries a repair hint. The model can correct arguments
  or choose another tool. Repeating the exact failed call is discouraged.
- An empty assistant reply gets one repair request.
- Retries stop when the technician stops the run or the budget is reached.

## Context snapshot

Injected once per run, under 1 KB:

- active screen
- current time and time zone
- whether auto mode is on
- whether registry changes are allowed
- CPU brand, memory total, and uptime from the live sample, with its sample
  time

Machine identity, OS build, and elevation come from `get_machine_specs` when the
question needs them, not from an eager probe.

Not sent by default: machine serial, OS serial, usernames in paths, IPv4
addresses. An "Include identifiers" setting in AI settings can add them. The
panel lists what the snapshot carries on every run.

## Tool contract

```ts
type AgentTool = {
  name: string;
  /** Progress copy, present participle, sentence case. */
  label: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  /** Actions propose first; auto mode may run them without a card. */
  kind?: "read" | "action";
  timeoutMs?: number;
  run(args: unknown, ctx: ToolContext): Promise<ToolResult>;
};

type ToolResult = {
  /** One line shown in the step row after the call. */
  summary: string;
  /** Aggregated payload sent to the model. Hard cap 1.5 KB. */
  digest: unknown;
  /** Full shaped evidence for read_evidence. Local only. Hard cap 8 KB. */
  evidence: unknown;
  cached?: boolean;
  /** The action was refused, denied, timed out, or cancelled. */
  skipped?: boolean;
};
```

The run assigns an evidence id equal to the provider's tool call id. That id
links the step, the digest, and `read_evidence`.

Rules:

- `name`, `label`, and `description` are fixed in code. The model cannot invent
  a tool or change a label.
- Arguments are validated and clamped before the handler runs.
- `digest` is what enters the message history. `evidence` never leaves the PC
  except through a later `read_evidence` call the model makes on purpose.
- Each digest is capped at 1.5 KB. Lists are trimmed to the most relevant rows
  and state how many were omitted.
- A failed handler returns an error string to the model and a failed step to the
  UI. The run continues.
- An action tool calls `ctx.requestConfirmation(proposal)` and waits. Refusal,
  denial, timeout, or cancel returns a skipped result; nothing runs.
- Tool descriptions stay one sentence and schemas stay minimal. Tool
  definitions are resent on every provider turn, so their size is a per-turn
  cost.

## Tool catalog

The current registry has specs, battery, storage, printer, service, process,
signature, power, and event reads, the two binary audits, `service_action`,
`stop_process`, `run_shell_command`, and `read_evidence`. The remaining catalog
entries follow once the loop is stable.

Printer reads use standard SNMP v2c tables and the unauthenticated Epson
status page. The probe returns model, serial, firmware, status, error flags,
display text, uptime, network addresses and MAC, ink or toner, paper and output
trays, covers, page and usage counts, supported languages, media paths, and
parsed Epson web page fields. The Epson usage page supplies total, B&W, color,
simplex/duplex, by-size, by-function, and by-print-language page counts plus
the first printing date. A printer that asks for a web password only loses the
web fields; SNMP fields still return. The tool never captures a password and
never asks the model to install an SNMP client.

| Tool | Step label | Source | Returns |
| --- | --- | --- | --- |
| `get_machine_specs` | Reading computer specifications | `logs_snapshot`, `resource_history` | OS, manufacturer, model, CPU, cores, RAM, GPU, disks |
| `get_battery_health` | Reading battery health and cycle count | `logs_snapshot`, `battery_report`, `resource_history` | design and full-charge capacity, health percent, cycle count, runtime estimates, charge, status |
| `get_storage_health` | Reading disk health and SMART data | `logs_snapshot` | media, bus, health, wear, temperature, power-on hours, SMART flags |
| `get_printer_status` | Reading printer status, supplies, and network details | new `printer_status`, `list_devices`, `list_printers` | model, serial, firmware, status, errors, display, uptime, network addresses and MAC, ink or toner, trays, covers, page count, languages, media paths, Epson web details, and source results |
| `list_services` | Listing Windows services | `list_services` | name, state, start mode, account, binary path; full rows in evidence |
| `list_processes` | Listing running processes | `get_processes` | pid, name, path, CPU, memory, GPU |
| `check_binary_signatures` | Verifying binary signatures | new `check_signatures` | signed, signer, trust result per path |
| `audit_service_binaries` | Verifying service binaries | `list_services`, `check_signatures` | exceptions and counts for automatic and running services |
| `audit_process_binaries` | Verifying process binaries | `get_processes`, `check_signatures` | exceptions and counts for running processes, user-writable paths first |
| `service_action` | Preparing service action | `list_services`, `start_service`, `stop_service`, `restart_service` | a proposal; start/stop/restart after approval or auto mode, then a fresh state check |
| `stop_process` | Preparing process stop | `get_processes`, `terminate_process` | a proposal; one PID after approval or auto mode, then a fresh identity check |
| `run_shell_command` | Preparing shell command | Rust `review_shell_command`, `run_shell_command` | a proposal with the exact command, risk, warnings; stdout, stderr, exit code after approval or auto mode |
| `get_power_history` | Reading shutdown and restart records | `power_history` | uptime, sleep, fast startup, stops by kind, events |
| `get_system_events` | Reading curated diagnostic events | `logs_snapshot` | group id, level, count, last time, headline |
| `get_security_posture` | Checking Defender, firewall, and encryption | `logs_snapshot` | Defender state, signatures, firewall profiles, BitLocker, Secure Boot, TPM |
| `get_reliability_records` | Reading reliability records | `logs_snapshot` | product, source, message, event id, time |
| `get_thermal_state` | Reading CPU and GPU temperatures | `thermal_history` | package, hottest core, per-core, GPU, sensor method |
| `get_installed_software` | Listing installed software | `logs_snapshot` | name, version, publisher, install date |
| `get_drivers` | Listing driver inventory | `logs_snapshot` | device, version, date, signer |
| `read_evidence` | Reading stored evidence | run store | one named slice of an earlier result, capped |

### Cache

`logs_snapshot` runs a large PowerShell script and returns most of the static
inventory at once. The registry caches it per run so several tools can read
slices without repeat calls.

| Source | TTL |
| --- | --- |
| `logs_snapshot`, static inventory | 5 min |
| `logs_snapshot`, events | 60 s |
| `battery_report` | 5 min |
| `list_services` | 15 s |
| `get_processes` | 5 s |
| `power_history` | 60 s |
| `thermal_history` | 5 s |

A cached result keeps its original capture time in the evidence. The step row
shows "cached" when it did not re-read the machine. Caching saves machine time
and latency; it does not save tokens, because history grows on every turn.

## Token budget and evidence shaping

The model never receives raw logs. Every tool aggregates before its result
enters the message history.

### Shaping rules

- **Digest versus evidence.** The model gets the digest and an evidence id. The
  full shaped result stays in the run's evidence store for `read_evidence`, which
  fetches a named slice when the summary is not enough.
- **Aggregate before sending.** Group events by channel, provider, and event id.
  Send count, first and last time, level, and one headline. Never send every
  occurrence.
- **Return exceptions, not the set.** Signature checks report unsigned and
  untrusted paths plus counts. A clean result collapses to `182 signed, 0
  unsigned`.
- **Counts are part of the answer.** Every list result carries `total`,
  `returned`, and `dropped`. Every time-bounded result carries its window. The
  model must know when it is looking at a sample.
- **No padding.** Drop null and empty fields. Use ISO timestamps, base units with
  a suffix, and short stable keys.
- **Prefer one good call.** Tools accept filters so the model can ask for the 10
  events that matter instead of pulling 500 and filtering in prose.

### Budgets

| Item | Cap |
| --- | --- |
| Context snapshot | 400 tokens |
| Tool definitions, all | 2k tokens |
| Conversation history | 6k tokens, trimmed by tokens not messages |
| One tool digest | 1.5 KB, about 375 tokens |
| Input tokens per request | 24k context, then stop and answer with what it has |
| Output tokens per answer | Auto from the model cap, or a pinned 512-8192 value |

### Default shaping per tool

- `get_system_events`: last 24 h, warning and above, grouped, top 6 groups.
  Information level is available on request for boot and service-install
  events. One group by id on request. Raw detail strings only for that group.
- `list_services`: automatic start mode, all states, top 4, plus counts by
  state. Name and state filters. No descriptions in the digest.
- `list_processes`: top 6 by the requested metric, plus totals.
- `check_binary_signatures`: at most 80 paths per call, 5 exceptions.
- `audit_service_binaries` and `audit_process_binaries`: 5 exceptions and
  counts, at most 80 binaries, user-writable paths first.
- `get_power_history`: last 4 records per kind, one fact each.
- `service_action`: one proposal plus a short service brief. No service list
  dump, and no model-authored card text.
- `stop_process`: one proposal plus a short process brief. Exact PID only.
- `run_shell_command`: one exact command, one risk level, up to four warnings,
  and after approval or auto mode a digest with capped stdout, stderr, exit
  code, duration, and truncation. The full shaped output stays in
  `read_evidence`.
- `get_reliability_records`: grouped by product and source, top 15.
- `get_installed_software`: top 40 by install date, plus a count.
- `get_drivers`: top 30 by date, plus a count.
- `get_machine_specs`, `get_battery_health`, `get_security_posture`,
  `get_thermal_state`: small enough to send whole.
- `get_storage_health`: up to 8 disks plus SMART flags.
- `get_printer_status`: one printer sends a compact report in the digest with
  full details in evidence: identity, network, counters, supplies, trays,
  covers, languages, media paths, capped web details, and usage totals. The
  full Epson usage breakdown (by size, function, and print language) stays in
  evidence. Without an IP, it probes saved and installed printers, caps at 16,
  sends the top four compact rows in the digest, and keeps the rest in
  evidence. Each source failure and a web password prompt are named;
  unavailable fields are never filled in.

### History compaction

After each round, keep the last two full tool digests. Replace older tool
messages with their one-line summary and evidence id. The model can reopen any
of them with `read_evidence`. This keeps a 12-call investigation from resending
12 payloads on every turn.

### Accounting

- Request `usage.prompt_tokens`, `usage.completion_tokens`, `total_tokens`, and
  `usage.cost` from the provider and store them per turn. OpenRouter and
  OpenCode report cost in USD; when absent, leave it null instead of estimating.
- The message footer shows total tokens plus, when reported, input, output, and
  provider cost in USD.
- The header token meter sums reported total tokens and provider-reported USD
  cost across the active conversation. Its bar shows the last provider request's
  prompt tokens against the app's 24k input cap. The popover breaks out input,
  output, messages, last-request context, and provider cost. Missing cost values
  are not estimated.
- A run that hits the input cap stops calling tools and answers from the
  evidence it already has, labeled as partial.
- A final answer that hits the output cap is labeled partial and points to
  Max tokens or a different model in AI settings. A truncated tool-call turn is
  not treated as a truncated answer; the failed tool call reports its own error.

## Maliciousness policy

The agent must never call a binary malicious. It answers with facts and the
limits of those facts.

Allowed statements:

- "The service runs `C:\Users\name\AppData\Local\Temp\x.exe`, which has no valid
  Authenticode signature."
- "The file is signed by Microsoft Windows and the signature verifies."
- "The binary path is in a user-writable directory and the service runs as
  LocalSystem."
- "Signature verification was unavailable for this path."

Required when discussing suspicion:

- List the exact triggers (unsigned, untrusted signer, user-writable path,
  missing file, unusual account, unusual parent).
- Name services or processes without a readable binary path as unverified.
- End with "This is not a malware verdict."
- Recommend a scanner or a technician review when the facts warrant it.

Not allowed:

- Naming a specific malware family.
- Guessing intent from a process name.
- Treating an unsigned binary as proof of compromise.
- Claiming a clean result proves the PC is clean.

`check_binary_signatures` uses WinVerifyTrust and returns the signer subject and
the trust status. There is no reputation lookup.

## Provider requirements

- Tool calling is required for the agent. Add `supportsTools` to `AiModel`.
  OpenRouter models report it from `/models`; OpenCode reports capabilities from
  `/v1/models`. Unknown means optimistic, with a runtime fallback.
- Request body adds `tools` and `tool_choice: "auto"`.
- Response parsing reads `choices[0].message.tool_calls` and
  `finish_reason`. Empty content with tool calls is valid.
- If a provider rejects tools with a 400 or 422 error, retry once without tools,
  use only the context snapshot and conversation, and label the answer "No tool
  access with this model." The step trace stays empty. Never fake a trace.
- Models without tool support are marked in the model picker.

## Progress and thinking

- Each tool call is one step row: status mark, formal label, state, duration, and
  the result summary. JSON arguments and raw evidence stay out of the panel.
- The running step is the only motion in the panel. No pulsing dots or idle
  loops.
- Show a reasoning disclosure only when the provider returns a reasoning field.
  Label it "Reasoning reported by the model" and note that it may be
  incomplete. Never generate or paraphrase hidden reasoning.
- Copy: verb first, sentence case, no ellipsis. "Reading battery health and cycle
  count", not "Investigating Battery Health...". A running step reads "Reading
  battery health and cycle count" with a running mark; the completed row reads
  the same label plus a one-line result.

## UI

- Header: conversation tabs, a token meter, the AUTO badge, and panel actions.
  The token meter sits left of AUTO and shows the conversation total and
  provider-reported USD cost, with a bar for the last request against the app's
  24k input cap. Its popover breaks out input, output, messages, provider cost,
  and last-request context. The AUTO badge carries a lightning icon. The composer
  names the selected model and invites a question about the Windows machine.
- AI settings carries the Auto mode and Registry changes switches. Registry
  changes is off by default and uses a critical warning when on.
- Conversations, messages, titles, and the active tab persist in WebView storage
  (`loupe-ai.ai.chat.v1`). Pending runs and approvals do not survive a restart.
- Trace block sits above the answer. It expands while running and collapses to
  "6 steps · 3.2 s" when done. The technician can reopen it.
- The drawer renders the latest five exchanges. Older messages load in pages
  of five through a "Load earlier messages" control. Opening the panel always
  scrolls to the newest message.
- Answer: one-paragraph summary, a compact table for row data, up to two short
  bullets for implications, any failed or skipped probe, and at most one next
  check.
- Failed steps stay visible and are named in the answer.
- With auto mode off, a proposed action renders a thin-bordered confirmation bar
  above the composer. It names the target and action in a small mono title. The
  action button and Deny are the only choices. A progress bar under the title
  drains over the 2 minute approval window. Focus Deny, never the action button.
- A generated command adds a mono command block with a copy control, the
  purpose, up to four warnings, and a line stating that it runs with
  administrator rights and that a capped result is sent to the provider. The
  block scrolls; it never pushes the composer off screen.
- With auto mode on, no confirmation bar appears. The step trace and the answer
  are the visible record; the full command and result stay in the audit log.
- A refused, denied, timed-out, or cancelled action is a skipped step, not a
  failure.
- States: idle, starting, running, awaiting approval, stopped, failed, skipped,
  done.
- A stop control ends the run and keeps completed steps. The partial answer is
  labeled as partial.

## Privacy

The current product line says nothing leaves the PC unless the technician
exports. The AI panel is the exception, so it says so in place.

- The panel always names the provider and says the question and the data the
  agent reads are sent.
- The trace lists each step and its result summary. The digest sent to the
  provider is a bounded subset of the evidence; the full evidence stays local.
- Machine serial numbers, device instance IDs, and profile usernames are
  removed from both the digest and the stored evidence by default. The printer
  probe keeps the printer's own device facts, including its serial number, MAC
  address, and IP configuration, because the technician asked about that
  printer.
- Native provider requests carry the key through Rust. OpenRouter uses fetch.
- Conversation and trace remain local.
- Action decisions and results append to
  `%LOCALAPPDATA%\Loupe AI\actions.jsonl` on this PC. The log is not sent to the
  provider.
- Generated command output is read locally. A redacted, truncated digest is
  sent back to the provider so the model can interpret the result. The full
  shaped output stays in the local evidence store.

## Limits

- No fixed investigation round or tool-call cap. The loop runs until the model
  answers, the technician stops it, or the input context cap is reached.
- 24k input tokens per request, then stop and answer from existing evidence.
- 6k tokens of conversation history, trimmed oldest first.
- 1.5 KB per tool digest.
- 30 s per read tool, 180 s per service or process action tool, 300 s per shell
  command tool, 120 s per provider request.
- 3 action tool calls per run, including refused preflights. Each proposal needs
  its own decision.
- 3 provider attempts per provider turn, 2 read-tool attempts, 1 empty-answer
  repair. Action tools are not retried.
- 120 s to answer a confirmation card, then it cancels.
- One run at a time per conversation.
- A stop takes effect before the next tool call. A native provider request
  already in flight is ignored when it returns; it cannot be cancelled. A
  service command or generated command already sent to Windows is not rolled
  back.
- Read tools may not change the system. Action tools may change service or
  process state, or run one reviewed command, after approval or directly in auto
  mode. The action log, the signature and battery report temp files, and the command output
  buffer are the only app-side writes.

## Acceptance checks

- Battery: a 50 Wh design and 40 Wh full charge reports 80% health, the reported
  cycle count, and both values. If the battery report fails, fall back to
  Win32_Battery and name the failed report. A desktop with no battery says so
  and invents no number.
- Specs: values match the Logs screen for the same run.
- Services: automatic services list with paths; signature check flags an
  unsigned binary in a user-writable path without calling it malware.
- Processes: top processes by the requested metric, with paths and signatures.
  A process list renders as a table, not prose bullets.
- Format: a list of three or more items uses a compact table with short cells.
  Narrative is kept for conclusions and implications.
- Logs: events name the provider, event id, record id, and time.
- Logs volume: 500 events reduce to 6 groups or fewer and a digest under
  1.5 KB. Drilling into one group works through `read_evidence`.
- Services volume: 300 services reduce to counts plus 4 rows or fewer.
- Signatures: a 100-path check returns only exceptions plus counts.
- Tokens: a battery question stays under 6k input tokens and two tool calls. A
  logs question stays under 24k and never sends a raw detail string without a
  named group request.
- Provider without tools: fallback is labeled, no trace is shown.
- Retry: a 500 or timeout retries twice before the error is shown. A read-tool
  WMI or PowerShell failure retries once and can still complete.
- Action safety: a failed action is never retried automatically.
- Repair: a failed tool call includes a correction hint, and an empty assistant
  reply gets one repair request.
- Cancel: completed steps remain, the run stops, no late reply is appended.
- Trace: every row maps to a real call. No fabricated steps or timings.
- Action: with auto mode off, no service changes before the confirmation click.
  Deny, timeout, cancel, and closing the panel all leave the service state
  unchanged.
- Auto mode: with it on, a validated service or process proposal and a reviewed
  generated command run without a card. Blocked commands and protected targets
  are still refused, and the decision is logged.
- Registry: reads are available in both modes. A registry write returns a
  skipped step by default. With `allowRegistry` on, the manual card warns that
  the command changes the registry, auto mode runs it, and the result is logged.
- Registry: turning the setting on does not change file, service, security,
  account, driver, restart, or shutdown blocks.
- Action: a protected service for stop or restart, a non-stoppable service, a
  disabled service for start, and a no-op return a skipped step before any card
  appears.
- Action: after approval or in auto mode, a service that changed state,
  disappeared, or cannot be re-read is not touched. The result says nothing ran.
- Action: a successful start, stop, or restart re-reads the service and reports
  the verified state. A Windows error or a failed state read is shown and
  logged.
- Process action: a protected, self, missing, reused, or already-exited process
  returns a skipped step before any card appears.
- Process action: after approval or in auto mode, a process that exited or
  changed name is not touched. The result says nothing ran.
- Process action: a successful stop re-reads the process list and reports Exited.
  A Windows error or a failed state read is shown and logged.
- Process action: a failed stop is never retried automatically.
- Action: each decision or preflight refusal writes one line to the local action
  log.
- Action: no more than 3 action tool calls are allowed per investigation.
- Action: with auto mode off, the confirmation card names the target and action.
  The model's prose is not the only description.
- Command: with auto mode off, the card shows the exact command, the shell,
  warnings, and the administrator context.
- Command: with auto mode on, a reviewed command runs without a card and is
  written to the trace and audit log.
- Command: `Start-Process chrome` opens Chrome and returns without waiting.
  `Start-Process -Wait`, `Wait-Process`, `-Verb RunAs`, `-Credential`, and
  `-WindowStyle Hidden` are refused.
- Command: a blocked command returns a skipped step and runs nothing in both
  modes.
- Command: with auto mode off, denial, timeout, cancel, or closing the panel
  leaves the machine unchanged and writes an audit line.
- Command: a 30 s command that exceeds its timeout is killed with its process
  tree, reports the timeout and partial output, and is not retried.
- Command: a non-zero exit code is reported as a completed run with that code.
  A spawn failure is a failed step.
- Command: stdout and stderr are capped, ANSI escapes are removed, and the
  digest is redacted and truncated before it reaches the provider.
- Action: a pending card cannot survive closing the panel or switching
  conversations.
- Printer: a printer that answers SNMP MIB tables returns model, serial,
  firmware, status, error flags, display text, uptime, IP and mask, MAC,
  counters, trays, covers, languages, media paths, and each ink or toner
  percentage with its raw level and capacity.
- Printer: an Epson status page with CSS ink levels works when SNMP is disabled
  and adds scanner status, paper tray size and type, supply model codes,
  firmware, and web details when present.
- Printer: an open Epson usage page adds total, B&W, color, simplex/duplex,
  by-size, by-function, and by-language page counts and the first printing
  date, and the total fills the page/life counter when SNMP is disabled.
- Printer: a web password redirect only omits web fields; SNMP fields still
  return. A password redirect with no SNMP reports the missing sources and
  invents no values.
- Printer: an unreachable printer or timed-out SNMP probe names both failed
  sources and invents no ink or tray values.
- Printer: no IP probes saved and installed printers, caps at 16, and reports
  dropped or unprobed devices. A saved catalog failure does not block a probe
  for an explicit IP.
- Light and dark at 1024 and 1440 wide.

## Build order

1. Provider tool-call support: Rust `ai_chat` return shape, `aiChat.ts`,
   `supportsTools`.
2. Tool registry, cache, and the first four tools: specs, battery, services,
   processes.
3. Agent loop, step trace, cancel, error states.
4. `check_signatures` and `battery_report` commands, then storage, power,
   events, security.
5. Reliability, thermals, software, drivers.
6. Conversation persistence and Markdown export of the trace.
7. Service and process actions: proposal tools, confirmation card, state
   recheck, local audit log.
8. Generated shell commands: review rules, exact-command card, bounded
   execution, output shaping, local audit.
9. Configure actions: power plan, brightness, Game Mode, HAGS, Windows Update
   pause, startup apps, power timeouts, Fast Startup.
10. Higher-risk actions: printer install, PC restart/shutdown, driver changes.

## Decisions

1. Signature trust uses the Windows trust store through
   `Get-AuthenticodeSignature`. There is no publisher allowlist yet.
2. Identifiers stay redacted by default. An opt-in setting is future work.
3. The trace stays collapsed after completion. Steps show the label, status,
   duration, and result summary. JSON arguments and raw evidence stay out of the
   panel.
4. Tool support comes from model metadata, with one runtime fallback when a
   provider rejects tools.
5. Output budget defaults to Auto: the selected model's reported output cap,
   clamped to 512-8192, or 4096 when the provider does not report one. A
   technician can pin a number instead. An untouched saved config at the old
   1024 default migrates once; a technician can set 1024 again on purpose.
6. Actions are proposals, not model-executed commands. The first set is service
   start, stop, and restart, plus process stop. Protected and non-stoppable
   services and protected processes are refused. Every decision, refusal, and
   result is logged locally.
7. Process stop uses an exact PID and a fresh identity check. A failed stop is
   never retried automatically.
8. PC restart, shutdown, and driver install stay out of this pass. Registry
   changes are opt-in through the separate setting.
9. Generated commands are a reviewed fallback, not free-form shell access. With
   auto mode off, the exact command is always shown and approved. With auto mode
   on, a Rust review blocks catastrophic and security-bypassing operations, and
   every run is bounded and logged. The review is a guardrail, not a sandbox.
10. Opening an app is a normal command: `Start-Process` is allowed and returns
    after the launch request. Waiting, elevation, alternate credentials, and
    hidden windows are refused so the timeout cannot kill the app and so the
    launch stays visible.
11. Registry reads are always available. Registry writes are a separate opt-in
    setting, off by default, because a registry edit can break Windows or an app
    and is not reversible by the agent. The setting is passed into the Rust
    review; it does not remove any other block.
12. Printer details use two read-only local-network checks: an SNMP v2c client
    for standard MIB tables (system, interface, IP, Host Resources, Printer MIB,
    and Epson model/serial OIDs) and the unauthenticated Epson `INFO_PRTINFO`
    status page plus the `INFO_MENTINFO` usage page. The SNMP client is native
    Rust so no external SNMP tool is required. The web probe accepts the printer's self-signed certificate
    because it only reads public status and sends no credentials. The tool
    never logs in, captures a password, or treats a missing source as a zero
    value.
