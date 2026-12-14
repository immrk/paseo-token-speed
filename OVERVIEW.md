Token Speed displays real-time model generation speed (tok/s) and time to first token (TTFT) above the agent composer. Instead of estimating tokens from visible characters, it reads actual usage counters and step timestamps directly from local agent session storage and defaults to the latest completed model step.

## How it works

When an agent tab is open, the plugin queries a daemon-side RPC (`speed.read`) that reads the agent's local session store on the host and caches parsed results by file fingerprint (`dev:ino:size:mtimeNs:ctimeNs`).

- Antigravity: opens `~/.gemini/antigravity-cli/conversations/<uuid>.db` in read-only mode via Node's built-in `node:sqlite` (`DatabaseSync`), decodes `steps` and `gen_metadata` protobuf records without third-party dependencies, and separates TTFT from pure decode duration.
- Claude Code: reads `~/.claude/projects/*/<sessionId>.jsonl`, deduplicates streaming chunks by `message.id`, and extracts output, thinking, input, and cache token counts with adjacent step timestamps.
- Codex: reads `~/.codex/sessions/**/rollout-*<sessionId>.jsonl` (including `.jsonl.zst` via `node:zlib` `zstdDecompressSync`) and computes per-step deltas from `task_started` and `token_count` events.
- Pi: reads `~/.pi/agent/sessions/*/*_<sessionId>.jsonl` assistant message usage (`output`, `reasoning`, `input`, `cacheRead`, `cacheWrite`) and step timestamps.
- Other providers: falls back to output token deltas observed from Paseo's `agent.lastUsage`.

While an agent is running, the composer pill polls `speed.read` every 1,000 ms and optionally shows a 500 ms live step timer. When the agent is idle, polling stops and refreshes once whenever agent status or activity timestamps change.

## Setup and requirements

No accounts, API keys, or external tools are required.

- Paseo 0.20.3 or later on both the daemon and the app.
- Works on macOS, Linux, and Windows daemon hosts with Paseo desktop, web, iOS, and Android clients.
- Zero third-party runtime dependencies; no build step is required.

## Interface and settings

Clicking the composer pill opens a detail popover with quick switchers (persisted to host settings) for scope (`Latest Step`, `This Turn`, `Session Avg`) and formula (`Decode`, `Incl. TTFT`), along with TTFT, decode duration, output tokens (with thinking token breakdown when reported), cache hit rate, a three-scope comparison row, and a bar chart of the last 8 steps.

Host-level settings are also available under Settings > Plugins > Token Speed:

- Default pill scope: Latest Step (default), This Turn, or Session Avg.
- Speed formula: Decode (default, `outputTokens * 1000 / streamMs`) or Incl. TTFT (`outputTokens * 1000 / (ttftMs + streamMs)`).
- Show TTFT in pill: off by default.
- Show live elapsed timer: on by default.

Interface text supports English and Simplified Chinese and follows Paseo's language setting.

## Data access and privacy

- Local filesystem reads only: reads only session database or JSONL files inside the known provider directories listed above, verified against path traversal with `realpathSync`.
- No files are written or modified on disk, no shell commands or subprocesses are executed, and no external network requests are made.
- Message text, prompts, and credentials are never extracted or returned. Only token counters, timestamps, and model names are sent from the daemon host to the connected Paseo client.

## Known limits

- Exact separation of TTFT and pure decode duration depends on provider logs. Antigravity provides exact TTFT and decode stream timings; Claude Code, Codex, Pi, and the fallback reader report overall step duration without a separate TTFT figure.
- Steps with measured duration under 100 ms or computed throughput above 10,000 tok/s are suppressed as `null` to prevent misleading spikes.
- If an Antigravity SQLite database is temporarily locked (`SQLITE_BUSY` or `SQLITE_LOCKED`), the reader serves the previous cached snapshot until the next refresh.
