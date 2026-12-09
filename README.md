# Pi Partner (`pi-partner`)

[中文文档](./README.zh-CN.md)

**Pi Partner** is an Antigravity plugin that pairs Antigravity's primary model (Gemini as **Planner & Reviewer**) with your local **Pi Coding Agent** (`@earendil-works/pi-coding-agent`) running your own configured models from `~/.pi/agent/` as the **Executor**.

## Key Capabilities

- **Turn-by-Turn Structural Context Sync**: Incrementally parses Antigravity's `transcript.jsonl` / `transcript_full.jsonl` and Markdown artifacts, maps Antigravity file/shell/search tools (`read_file`, `write_file`, `edit_file`, `multi_replace_file_content`, `run_command`, `grep_search`, `find_by_name`, `list_dir`) to Pi's equivalent native tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`), skips `pi-partner` echo calls, and appends new turns to a persistent Pi `SessionManager` per conversation.
- **Zero-Config Native Model Reuse + Full Data Isolation**: Reads `~/.pi/agent/models.json` and `auth.json` **strictly read-only** (never locking or modifying host Pi files), while storing all plugin state, auth overlays, sessions, and logs under `${PLUGIN_DATA}` (`~/.pi-partner/data` fallback).
- **Mid-Run Control & Non-Blocking Long Runs**: `execute` waits up to `waitSeconds` (default `240s`) and gracefully detaches into `running` status instead of hitting MCP timeouts; control live runs with `status`, `steer`, and `abort`.
- **MCP Apps Live Dashboard**: Ships an inline execution card and a Side Panel / Full-Page **Pi Partner** control center in Antigravity App (gracefully degrades to clean plain text on Antigravity CLI and IDEs).

## Architecture

```text
Antigravity (Gemini Planner)
  ├── hooks.json (scripts/hook-bridge.mjs) ──▶ ~/.pi-partner/bridge/
  ├── rules/pi-orchestrator.md
  └── mcp_config.json (dist/mcp-server.mjs)
        ├── Translator (transcript.jsonl + artifacts ──▶ Pi User/Assistant/ToolResult)
        ├── ReadOnlyHostCredentialStore (host ~/.pi/agent/ read-only + ${PLUGIN_DATA} isolated)
        ├── Pi Coding Agent SDK (SessionManager + 7 native tools)
        └── MCP Apps UI (dist/ui/run-card.html & dist/ui/dashboard.html)
```

## Installation

Prerequisites: Node.js `>=22` and at least one configured model/provider in `~/.pi/agent/models.json` / `auth.json`.

```bash
git clone https://github.com/hjd-hitsz/pi_partner.git
cd pi_partner
npm install
npm run build
agy plugin validate --strict .
agy plugin install .
```

The plugin installs enabled immediately with zero configuration prompts.

## Tools & Slash Commands

| Tool | Eager | Purpose |
|---|---|---|
| `execute` | Yes | Sync Antigravity context into Pi and execute a scoped coding task (`sync` or `async`). Renders inline card in Antigravity App. |
| `status` | Yes | Query live/latest run status, synced steps, tool trace, modified files, usage, and log path. |
| `steer` | Yes | Send mid-run `steer` or queued `followUp` instructions to an active Pi session. |
| `abort` | Yes | Gracefully abort the active Pi run. |
| `monitor` | No | Open the **Pi Partner** dashboard in Side Panel (`aux_pane`) or Left Sidebar (`global`). |
| `sessions` | No | `list` sessions, `inspect` translated context, `compact` history, or `reset` a conversation mapping. |
| `models` | No | `list` available `~/.pi/agent/` models or `set` the active model & thinking level per conversation. |

Slash commands: `/pi-delegate` and `/pi-monitor`.

## Data Isolation

| Resource | Host `~/.pi/agent/` | Pi Partner `${PLUGIN_DATA}` |
|---|---|---|
| `models.json` | Read-only | Optional `${PLUGIN_DATA}/agent/models.json` override |
| `auth.json` | Read-only (no lockfile) | Writes go only to `${PLUGIN_DATA}/agent/auth-overlay.json` |
| `settings.json` | Seeded read-only on first run | `${PLUGIN_DATA}/agent/settings.json` |
| `sessions/` | Untouched | `${PLUGIN_DATA}/sessions/<conversationId>.jsonl` |

## Security Note

Pi Partner passes through Pi's native coding tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) directly without additional path or command sandboxing. Run untrusted workloads inside a container or VM.
