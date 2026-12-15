---
name: pi-monitor
description: >-
  Open the Pi Partner interactive dashboard, switch local models or thinking levels from `~/.pi/agent/`, inspect synced Antigravity-to-Pi context, compact or reset sessions, or check plugin updates. Use whenever the user asks about Pi models, sessions, sync state, or the dashboard (打开控制面板、切换本地模型、调整思考深度、查看/压缩/重置会话、检查插件更新). Don't use for delegating code edits or bug fixes (use pi-delegate instead).
---
# Monitor & Configure Pi Partner

Use `pi-partner_pi` tools (`mcp_pi-partner_pi_*` or `call_mcp_tool` on `pi-partner_pi`) to inspect or configure the local Pi executor:
- **`monitor`**: Launch the interactive Pi Partner dashboard in Antigravity App's Side Panel (`aux_pane`) or full-page (`global`), including live multi-run monitoring, net-delta Diffs, context window watermark bar, Steer/Abort controls, and checking/installing plugin updates from GitHub Releases.
- **`models`** (`list`, `set_default`, `set`, `use_default`, `set_enabled`): List models from `~/.pi/agent/`, configure the global default model and thinking level, set or clear a per-conversation model override, or enable/disable models in the model list.
- **`sessions`** (`list`, `inspect`, `compact`, `cancel_compact`, `branches`, `fork`, `switch_branch`, `delete_branch`, `set_worktree_mode`, `worktrees`, `apply_worktree`, `cleanup_worktree`, `reset`): List mapped conversations, preview incrementally translated Antigravity-to-Pi context, compact (or queue post-run compact for) long Pi history, manage warm branches/forks, configure worktree isolation (`in_place` / `smart` / `always`), apply or clean up completed worktrees, or reset a conversation mapping.
- **`status`**: Check live or latest run status (optionally specifying `runId`, `offset`/`limit` for paginated full output, `diffFile` for a full file patch, or `includeRuns: true`), tool trace, modified files, and token usage on demand (do **not** poll in a timer loop).
