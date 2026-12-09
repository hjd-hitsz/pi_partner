---
name: pi-delegate
description: >-
  Implement features, modify workspace code, refactor modules, fix bugs, write tests, or run build/test verification loops using the local Pi Coding Agent executor (`mcp_pi-partner_pi_execute`). Use whenever a user asks to write/edit code or fix bugs in the repo (实现功能、修改代码、重构、修 bug、写测试、跑构建验证). Don't use for pure Q&A, read-only explanations, or switching Pi models/opening the dashboard (use pi-monitor instead).
---
# Delegate Task to Pi Partner

1. **Explore & Scope (Read-Only)**: Inspect relevant files read-only and summarize the goal, exact target file paths, negative constraints, and verification commands (`npm test`, `pytest`, lint, build). Never modify workspace files directly using built-in write/edit tools.
2. **Launch Background Execution**: Call `mcp_pi-partner_pi_execute` with a crisp `task` prompt (and optional `provider`/`model`/`thinkingLevel` if requested). Leave `mode` and `waitSeconds` **omitted** so Antigravity runs it as a native background task until full completion.
3. **Yield Immediately (NO Timers)**: After launching `mcp_pi-partner_pi_execute`, do **NOT** call `schedule` or set timers to poll `mcp_pi-partner_pi_status`. End your turn cleanly and wait for Antigravity's automatic reactive wakeup when the background task completes.
4. **Mid-Run Control & Final Verification**:
   - If the user interrupts mid-run, use `mcp_pi-partner_pi_steer` (`delivery: "steer"` or `"followUp"`) or `mcp_pi-partner_pi_abort`.
   - Once automatically woken on completion, review `modifiedFiles` and command outputs in the workspace before reporting final status.
