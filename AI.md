# AI features

The AI surface is a context-aware investigation agent, not a one-shot chat.
It answers questions about this PC by calling read-only Windows probes, showing
each step, and summarizing the evidence. It can also propose service start,
stop, and restart actions, a process stop, or one generated PowerShell or CMD
command; the technician approves each one before it runs. Full design:
[AI-AGENT.md](docs/AI-AGENT.md). Scope and build order: [BUILD.md](docs/BUILD.md),
sections 12 to 14.

## What it does

- **Hardware and health** — computer specifications, battery design versus
  full-charge capacity, cycle count, active runtime estimates, and storage
  SMART data. Thermals follow in a later slice.
- **Security posture** — service and process binary signatures. Defender state,
  firewall profiles, BitLocker, Secure Boot, and TPM follow in a later slice.
- **Logs and events** — curated System and Application diagnostic events, plus
  shutdown and restart history. Reliability records follow in a later slice.
- **Printer status and supplies** — reads printer model, serial, firmware,
  status, error flags, display text, uptime, IP and MAC configuration, page
  count, ink or toner levels, paper and output trays, covers, supported
  languages, media paths, and Epson web status and usage page details for saved
  or installed network printers. The probe uses native SNMP v2c MIB reads and
  the unauthenticated Epson web status and usage pages. If SNMP is silent or the web page asks
  for a password, the answer names the failed source and keeps the fields the
  other source returned.
- **Actions** — proposes service start, stop, and restart, plus stopping a
  running process. With auto mode off, the technician sees the exact target and
  action, then approves or denies it. Auto mode runs reviewed actions directly.
- **Generated commands** — when no structured action covers a direct request,
  the agent can propose one PowerShell or CMD command. With auto mode off, the
  card shows the exact command, its risks, and the administrator context. Auto
  mode runs reviewed commands directly. Blocked commands never run.
- **App launch** — can open an installed app or URL with `Start-Process` or
  `start`. Waiting, elevated, alternate-credential, and hidden launches are
  refused.
- **Registry changes** — reads are always available. Writes are off by default
  and can be enabled with the explicit Registry changes switch in AI settings.
- **Token meter** — the chat header shows the conversation's total tokens,
  provider-reported USD cost, and a context bar against the app's 24k input cap.
  The popover breaks out input, output, messages, provider cost, and
  last-request context. Missing cost values are not estimated.

The model decides which probe to run next. The technician sees the chain:
"Reading battery health and cycle count", "Verifying binary signatures", and
so on, with real durations and results. Lists of processes, services, disks, and
events render as compact tables instead of prose bullets. Hidden reasoning is
never generated or summarized. Completed steps collapse but stay available.

## How a run works

1. A small context snapshot is sent: active screen, time and time zone, auto
   mode, registry-change permission, CPU brand, memory, uptime, and the sample
   time. Serials, usernames, and addresses are redacted by default.
2. The model requests tools or answers directly.
3. Read tools are validated and executed immediately. The model receives an
   aggregated digest under 1.5 KB; the full shaped result stays local for
   read_evidence. Action tools propose; the app re-reads the target and waits
   for approval unless auto mode is on.
4. Logs and inventories are grouped and counted before sending. Old tool digests
   compact to a summary plus evidence id as the run grows.
5. The loop has no fixed round or tool-call cap. It runs until the model
   answers, the technician stops it, or a request reaches the 24k input token
   context cap.
6. The answer names anything that failed or was unavailable.

## Guardrails

- AI never invents machine stats, timings, or fix results.
- A missing sensor or failed probe is reported as missing, never filled in.
- AI output is labeled as AI-generated.
- The agent reports signature and path facts. It never calls a binary malicious
  and never treats a clean scan as proof the machine is clean.
- Read tools cannot change anything. The action tools propose service start,
  stop, restart, process stop, and one reviewed shell command. The printer
  probe is read-only, sends no credentials, and reports a missing SNMP reply or
  web password prompt as an unavailable source without discarding the fields
  the other source returned.
- A protected service for stop or restart, a non-stoppable service, or a
  protected process is refused before any confirmation card.
- A generated command is reviewed first. Disk and boot changes, service and
  process control, account and security changes, driver installs, restart and
  shutdown, and protected Windows deletion are refused before execution.
  Registry writes are refused unless the explicit Registry changes setting is
  on; registry reads remain available. Opening an app with `Start-Process` is
  allowed; waiting, elevation, alternate credentials, and hidden windows are
  refused. With auto mode off, the exact command is shown for review. With auto
  mode on, the review and audit log are the guardrails. The review is a
  guardrail, not a sandbox.
- With auto mode off, the confirmation card is the only way an action runs.
  Deny, timeout, closing the panel, or switching conversations changes nothing.
  With auto mode on, reviewed actions and commands run directly. Blocked
  commands are still refused before execution.
- Transient provider and read-tool failures retry automatically. A bad key or
  an invalid request is not retried. A failed action is never retried
  automatically.
- After an action, the app re-reads the target and reports the verified state
  or the error. A failed re-read is logged too.
- Every action decision, refusal, and result is written to a local
  `%LOCALAPPDATA%\Loupe AI\actions.jsonl` log.
- The panel names the provider and says the question and probe data are sent.
- Demo data is labeled as demo data wherever it appears.
- PC restart, shutdown, driver install, and protected Windows deletion stay out
  of the agent. Registry edits require the explicit setting. File deletion is
  allowed only inside a reviewed generated command that targets a non-system
  path.

## Provider support

- Tool calling is required for the full experience.
- API keys are stored in Windows Credential Manager, not in WebView storage.
- OpenRouter uses browser fetch; OpenCode and OpenCode Go use the Rust
  `ai_chat` command.
- A provider that rejects tools gets one labeled fallback without tools. No
  trace is shown because no tools ran.
- Models without tool support are marked in the model picker.
