# Token Speed (`token-speed`)

Real-time model generation speed (`tok/s`) and time to first token (`TTFT`) for [Paseo](https://paseo.sh), read directly from local agent session storage with zero third-party runtime dependencies.

## Features

- **Per-step real throughput**: Defaults to the latest completed model step (`decode` speed) instead of estimating from visible characters or showing only sluggish session-long averages.
- **Two speed formulas**:
  - **Decode** (default): `outputTokens * 1000 / streamMs` (excludes TTFT and tool execution time).
  - **Incl. TTFT**: `outputTokens * 1000 / (ttftMs + streamMs)`.
- **Multi-provider local readers**:
  - **Antigravity**: Read-only `node:sqlite` (`DatabaseSync`) with a zero-dependency protobuf decoder for `steps` and `gen_metadata`, exact TTFT/decode separation, `.db` + `.db-wal` fingerprint caching, and lock-safe fallback.
  - **Claude Code**: Parses `~/.claude/projects/*/<sessionId>.jsonl`, deduplicating streaming chunks by `message.id` and extracting thinking and cache tokens.
  - **Codex**: Parses `~/.codex/sessions/**/rollout-*<sessionId>.jsonl` and `.jsonl.zst` (via built-in `node:zlib` `zstdDecompressSync`).
  - **Pi**: Parses `~/.pi/agent/sessions/*/*_<sessionId>.jsonl` assistant usage (`output`, `reasoning`, `input`, `cacheRead`, `cacheWrite`).
  - **Fallback**: Tracks output token deltas from Paseo `agent.lastUsage` for other providers.
- **Smart composer pill & popover**:
  - Polls every `1000 ms` with an optional `500 ms` live step timer while running; stops polling when idle and refreshes immediately on activity updates.
  - Popover offers persisted quick toggles (`Latest Step` / `This Turn` / `Session Avg` and `Decode` / `Incl. TTFT`), TTFT, decode time, output + thinking tokens, cache hit rate, three-scope comparison, and a recent 8-step bar chart.
- **Cross-platform & bilingual**: Pure React Native primitives and `@getpaseo/plugin/client/ui` components using `theme.colors.*` and `tabular-nums`, with English and Simplified Chinese translations.

## Installation

Install directly from GitHub:

```bash
paseo plugin add git:immrk/paseo-token-speed
```

Or install from a local clone:

```bash
git clone https://github.com/immrk/paseo-token-speed.git
cd paseo-token-speed
npm install
npm run typecheck
paseo plugin install "$(pwd)"
```

## Project Structure

```text
paseo-token-speed/
├── paseo-plugin.json        # Manifest, icon, media, and zh-CN translations
├── OVERVIEW.md              # English registry listing page
├── OVERVIEW.zh-CN.md        # Simplified Chinese registry listing page
├── index.client.tsx         # Registers composer pill and settings screen
├── index.server.ts          # Registers host settings and speed.read RPC
├── shared/
│   ├── contracts.ts         # Zod RPC & settings contracts
│   └── metrics.ts           # Rate formulas, anti-spike guards, aggregation
├── server/
│   ├── speed-service.ts     # Unified provider dispatch and aggregation
│   ├── protobuf.ts          # Minimal zero-dependency protobuf wire decoder
│   ├── fingerprint.ts       # File fingerprint cache & realpath jail
│   ├── session-id.ts        # Session UUID/path extraction
│   └── readers/             # Antigravity, Claude, Codex, Pi, Fallback readers
└── client/
    ├── speed-pill.tsx       # Composer pill component
    ├── speed-popover.tsx    # Metrics detail popover
    ├── settings-screen.tsx  # Host settings screen
    ├── use-speed-data.ts    # Smart polling + live timer hook
    ├── format.ts            # Tabular numeric formatting helpers
    └── i18n.ts              # English & Simplified Chinese translations
```

## Development

```bash
npm install
npm run typecheck
paseo plugin reload token-speed
paseo plugin logs token-speed
```

## Privacy & Security

- Strictly read-only access to known local agent session folders with `realpathSync` path containment checks.
- Zero runtime dependencies, zero subprocess execution, zero file writes, and zero external network calls.
- Never reads or transmits prompt content, assistant text, or credentials.

## License

[MIT](./LICENSE)
