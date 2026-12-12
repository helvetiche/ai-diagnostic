# AI features

The AI surface is a context-aware investigation agent, not a one-shot chat.
It answers questions about this PC by calling read-only Windows probes, showing
each step, and summarizing the evidence. It can also propose service start,
stop, and restart actions; the technician approves each one before it runs.
Full design: [AI-AGENT.md](docs/AI-AGENT.md). Scope and build order:
[BUILD.md](docs/BUILD.md), sections 12 and 13.

## What it does

- **Hardware and health** — computer specifications, battery design versus
  full-charge capacity, cycle count, active runtime estimates, and storage
  SMART data. Thermals follow in a later slice.
- **Security posture** — service and process binary signatures. Defender state,
  firewall profiles, BitLocker, Secure Boot, and TPM follow in a later slice.
- **Logs and events** — curated System and Application diagnostic events, plus
  shutdown and restart history. Reliability records follow in a later slice.
- **Actions** — proposes service start, stop, and restart, plus stopping a
  running process. The technician sees the exact target and action, then
  approves or denies it. Nothing runs without that click.

The model decides which probe to run next. The technician sees the chain:
"Reading battery health and cycle count", "Verifying binary signatures", and
so on, with real durations and results. Lists of processes, services, disks, and
events render as compact tables instead of prose bullets. Hidden reasoning is
never generated or summarized. Completed steps collapse but stay available.

## How a run works

1. A small context snapshot is sent: active screen, time and time zone, CPU
   brand, memory, uptime, and the sample time. Serials, usernames, and
   addresses are redacted by default.
2. The model requests tools or answers directly.
3. Read tools are validated and executed immediately. The model receives an
   aggregated digest under 1.5 KB; the full shaped result stays local for
   read_evidence. Action tools only propose; the app re-reads the target and
   waits for approval.
4. Logs and inventories are grouped and counted before sending. Old tool digests
   compact to a summary plus evidence id as the run grows.
5. The loop repeats within fixed limits: 8 investigation rounds plus one summary
   request, 12 tool calls, and 24k input tokens per request.
6. The answer names anything that failed or was unavailable.

## Guardrails

- AI never invents machine stats, timings, or fix results.
- A missing sensor or failed probe is reported as missing, never filled in.
- AI output is labeled as AI-generated.
- The agent reports signature and path facts. It never calls a binary malicious
  and never treats a clean scan as proof the machine is clean.
- Read tools cannot change anything. The action tools propose service start,
  stop, restart, and process stop.
- A protected service for stop or restart, a non-stoppable service, or a
  protected process is refused before any confirmation card.
- The confirmation card is the only way an action runs. Deny, timeout, closing
  the panel, or switching conversations changes nothing.
- Transient provider and read-tool failures retry automatically. A bad key or
  an invalid request is not retried. A failed action is never retried
  automatically.
- After an action, the app re-reads the target and reports the verified state
  or the error. A failed re-read is logged too.
- Every action decision, refusal, and result is written to a local
  `%LOCALAPPDATA%\WIT-RCS\actions.jsonl` log.
- The panel names the provider and says the question and probe data are sent.
- Demo data is labeled as demo data wherever it appears.
- PC restart, shutdown, driver install, registry edits, and file deletion stay
  out of the agent.

## Provider support

- Tool calling is required for the full experience.
- OpenRouter uses browser fetch; OpenCode and OpenCode Go use the Rust
  `ai_chat` command.
- A provider that rejects tools gets one labeled fallback without tools. No
  trace is shown because no tools ran.
- Models without tool support are marked in the model picker.
