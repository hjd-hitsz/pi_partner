# Pi Partner (`pi-partner`)

[中文文档](./README.zh-CN.md)

**Pi Partner** is an Antigravity plugin that pairs Antigravity's primary model (Gemini as **Planner & Reviewer**) with your local **Pi Coding Agent** (`@earendil-works/pi-coding-agent`) running your own configured models from `~/.pi/agent/` as the **Executor**.

## Key Capabilities

- **Turn-by-Turn Structural Context Sync**: Incrementally parses Antigravity's `transcript.jsonl` / `transcript_full.jsonl` and Markdown artifacts, maps Antigravity file/shell/search tools (`read_file`, `write_file`, `edit_file`, `multi_replace_file_content`, `run_command`, `grep_search`, `find_by_name`, `list_dir`) to Pi's equivalent native tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`), skips `pi-partner` echo calls, and appends new turns to a persistent Pi `SessionManager` per conversation.
- **Zero-Config Native Model Reuse + Full Data Isolation**: Reads `~/.pi/agent/models.json` and `auth.json` **strictly read-only** (never locking or modifying host Pi files), while storing all plugin state, auth overlays, sessions, and logs under `${PLUGIN_DATA}` (`~/.pi-partner/data` fallback).
- **Native Background Execution & Right-Hand Side Panel Docking**: `execute` runs with Antigravity's `"background": "always"` and `"timeoutSeconds": -1` until completion while forwarding MCP `notifications/progress` and `AbortSignal` cancellations (`hub.abort()`), and `monitor` (`"eager": true`, `"background": "off"`) opens or refreshes the **Pi Partner** Side Panel (`aux_pane`) on the right so the main chat stays unobstructed and wakes automatically when Pi finishes; control live runs via `steer`, `abort`, or `status`.
- **MCP Apps Live Dashboard**: Ships an Execution-First Side Panel (`aux_pane`) / Full-Page (`global`) **Pi Partner** control center and inline execution card in Antigravity App (gracefully degrades to clean plain text on Antigravity CLI and IDEs).

## Architecture

```text
Antigravity (Gemini Planner / pi-partner Agent)
  ├── hooks.json (scripts/hook-bridge.mjs) ──▶ ~/.pi-partner/bridge/ (session sync + non-blocking loop nudge)
  ├── rules/AGENTS.md & agents/pi-partner.md
  └── mcp_config.json (dist/mcp-server.mjs, execute background: "always", monitor background: "off", timeoutSeconds: -1)
        ├── Translator (transcript.jsonl + artifacts ──▶ Pi User/Assistant/ToolResult)
        ├── ReadOnlyHostCredentialStore (host ~/.pi/agent/ read-only + ${PLUGIN_DATA} isolated)
        ├── Pi Coding Agent SDK (SessionManager + 7 native tools)
        └── MCP Apps UI (dist/ui/dashboard.html & dist/ui/run-card.html)
```

## Installation

Prerequisites: Node.js `>=22` and at least one configured model/provider in `~/.pi/agent/models.json` / `auth.json`.

### Option 1: Install from GitHub Release (Recommended)

Release archives are self-contained (with prebuilt `dist/`, production `node_modules/`, and no `.git/` directory), so no build step is needed and **in-UI one-click upgrades** work out of the box.

```bash
TMP_DIR=$(mktemp -d)
TAG=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/hjd-hitsz/pi_partner/releases/latest | sed 's|.*/||')
curl -fsSL "https://github.com/hjd-hitsz/pi_partner/releases/download/${TAG}/pi-partner-${TAG}.tar.gz" -o "$TMP_DIR/pi-partner.tar.gz"
tar -xzf "$TMP_DIR/pi-partner.tar.gz" -C "$TMP_DIR"
agy plugin install "$TMP_DIR/pi-partner"
rm -rf "$TMP_DIR"
```

> **Without `agy` CLI (Antigravity App only)**: Download `pi-partner-vX.Y.Z.tar.gz` from [GitHub Releases](https://github.com/hjd-hitsz/pi_partner/releases), extract it, and copy or replace the `pi-partner` folder at `~/.gemini/config/plugins/pi-partner` (`${PLUGIN_DATA}` is stored separately and preserved).

### Option 2: Install from Source (Local Development)

```bash
git clone https://github.com/hjd-hitsz/pi_partner.git
cd pi_partner
npm install
npm run build
agy plugin validate --strict .
rm -rf .tmp/release
npm run package:release -- --use-existing-node-modules
tar -xzf .tmp/release/pi-partner-v*.tar.gz -C .tmp/release
agy plugin install .tmp/release/pi-partner
```

> **Note**: Avoid running `agy plugin install .` directly inside a Git checkout if you want in-UI upgrades, because `agy plugin install .` copies `.git/` into `~/.gemini/config/plugins/pi-partner/`, which triggers the plugin's `dev-repo` guard and hides the **Upgrade** button in the dashboard.

The plugin installs enabled immediately with zero configuration prompts.

## Tools, Agent & Slash Commands

| Tool | Eager | Purpose |
|---|---|---|
| `execute` | Yes | Sync Antigravity context into Pi and execute a scoped coding task to completion inside Antigravity's native background task (`"background": "always"`, `"timeoutSeconds": -1`). |
| `monitor` | Yes | Open or refresh the **Pi Partner** dashboard in Side Panel (`aux_pane`, `"background": "off"`) or Left Sidebar (`global`) to track live background runs without blocking chat. |
| `status` | Yes | Query live/latest run status, synced steps, tool trace, modified files, usage, and log path on demand. |
| `steer` | Yes | Send mid-run `steer` or queued `followUp` instructions to an active Pi session. |
| `abort` | Yes | Gracefully abort the active Pi run (also wired automatically to MCP `AbortSignal` / Overview Cancel Task). |
| `sessions` | No | `list` sessions, `inspect` translated context, `compact` history, or `reset` a conversation mapping. |
| `models` | No | `list` models (with optional `includeDisabled`), `set_default` global model/thinking level, `set` or `use_default` per-conversation override, or `set_enabled` to toggle which models are enabled. |
| `update` | No | Dashboard helper (`visibility: ["app"]`): `check` GitHub Releases or `install` a SHA-256 verified release archive. |

- **Bundled Collaborative Primary Agent (`agents/pi-partner.md`)**: Select **Pi Partner** as the primary conversation agent in Antigravity App, `/agents` in CLI, or `agy --agent pi-partner`; uses prompt-first routing so pure Q&A and quick deterministic edits (1–3 steps or already-known code) run directly without using Pi as a copy-paste proxy, while substantial multi-step coding and build/test loops route by contract through `mcp_pi-partner_pi_execute` backed by a non-blocking `PostToolUse` + `PreInvocation` soft nudge in `hooks.json`.
- **Slash commands**: `/pi-delegate` and `/pi-monitor`.

## Upgrading in Antigravity & Releases

Antigravity's built-in **Customizations > Installed** menu only auto-updates Marketplace plugins (locally installed plugins only show enable/disable/uninstall, and `agy plugin` has no `update` subcommand). Use either Pi Partner's dashboard or re-run `agy plugin install` to upgrade.

- **In-UI One-Click Upgrade (Recommended)**: Open the **Pi Partner** dashboard (`/pi-monitor`) and click **Check Update** (or wait for the automatic startup check). When a newer GitHub Release is available, click **Upgrade to vX.Y.Z** to download the self-contained archive, verify `SHA256SUMS.txt`, and atomically install it via `agy plugin install` (or atomic directory swap) without affecting `${PLUGIN_DATA}`.
- **Troubleshooting — Only seeing "Check Update" / "Release" without an "Upgrade" button**:
  - If you previously installed via `agy plugin install .` from a Git clone, `.git/` was copied into `~/.gemini/config/plugins/pi-partner/`. Remove the copied metadata directory (`rm -rf ~/.gemini/config/plugins/pi-partner/.git`) or reinstall from a GitHub Release archive, then click **Check Update** again.
  - The upgrade button only appears when the latest GitHub Release version is strictly newer than your installed version.
- **Manual Upgrade (CLI / Folder Replace)**: Re-run the GitHub Release install commands above (`agy plugin install` atomically replaces `~/.gemini/config/plugins/pi-partner/` while keeping `${PLUGIN_DATA}` intact), or replace `~/.gemini/config/plugins/pi-partner/` manually if `agy` is unavailable. For local source checkouts, run `git pull && npm install && npm run build` and reinstall from the packaged archive.
- **Activating the New Version (Required)**: After upgrading on disk, restart the MCP server via **Customizations > Installed > Pi Partner > MCP > ⋮ > Restart** (or restart Antigravity App if `skills/`, `rules/`, `agents/`, `mcp_config.json`, or `hooks.json` changed; in CLI, start a new `agy` session).
- **Cutting a Release**: Keep `version` aligned in both `plugin.json` and `package.json`, then push a matching `vX.Y.Z` tag to trigger `.github/workflows/release.yml`, which builds, tests, validates, and publishes `pi-partner-vX.Y.Z.tar.gz` + `SHA256SUMS.txt`.

## Data Isolation

| Resource | Host `~/.pi/agent/` | Pi Partner `${PLUGIN_DATA}` |
|---|---|---|
| `models.json` | Read-only | Optional `${PLUGIN_DATA}/agent/models.json` override |
| `auth.json` | Read-only (no lockfile) | Writes go only to `${PLUGIN_DATA}/agent/auth-overlay.json` |
| `settings.json` | Seeded read-only on first run | `${PLUGIN_DATA}/agent/settings.json` |
| `model-config.json` | Untouched | `${PLUGIN_DATA}/model-config.json` (global default, enabled models, per-conversation overrides) |
| `sessions/` | Untouched | `${PLUGIN_DATA}/sessions/<conversationId>.jsonl` |

## Security Note

Pi Partner passes through Pi's native coding tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) directly without additional path or command sandboxing. Run untrusted workloads inside a container or VM.
