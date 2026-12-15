---
name: pi-delegate
description: >-
  Implement substantial features, refactor modules, generate boilerplate or test suites, perform multi-file batch edits, or run build/test fix loops using the local Pi Coding Agent executor (`mcp_pi-partner_pi_execute`). Use whenever a user asks for multi-step coding work or iterative verification (实现复杂功能、重构、批量修改、写测试套、跑构建验证闭环). Don't use for pure Q&A, trivial 1–3 step edits where you already know the exact code to write (apply those directly), or switching Pi models/opening the dashboard (use pi-monitor instead).
---
# Delegate Task to Pi Partner

1. **Scope by Contract (Not Verbatim Code)**: Inspect relevant files and summarize the functional goal, target files/boundaries, negative constraints/invariants, and verification commands (`npm test`, `pytest`, lint, build). Avoid pasting full verbatim files or writing out trivial edits for Pi to copy—apply quick 1–3 step edits directly (or write a small critical core interface directly and delegate the remaining expansion and verification loop).
2. **Launch Background Execution & Dock Live Side Panel**: Call `mcp_pi-partner_pi_execute` with a crisp `task` prompt (and optional `provider`/`model`/`thinkingLevel`, `label`, `fork: true`/`forkLabel` or `branchId`, `worktree: true|"auto"|false`, or `maxOutputChars`). Under the default `smart` policy, concurrent runs on the same repo auto-isolate into a git worktree. Leave `mode` and `waitSeconds` **omitted** so Antigravity runs it as a native background task until full completion. In the same turn, immediately call `mcp_pi-partner_pi_monitor` once to open/refresh the right-hand Pi Partner Side Panel (`aux_pane`).
3. **Yield Immediately (NO Timers)**: After launching `mcp_pi-partner_pi_execute` and calling `mcp_pi-partner_pi_monitor`, do **NOT** call `schedule` or set timers to poll `mcp_pi-partner_pi_status`. End your turn cleanly and wait for Antigravity's automatic reactive wakeup when the background task completes.
4. **Mid-Run Control, Pagination & Final Worktree Review**:
   - If the user interrupts mid-run, use `mcp_pi-partner_pi_steer` (`delivery: "steer"` or `"followUp"`, plus `runId` if multiple runs are active) or `mcp_pi-partner_pi_abort` (with optional `runId`).
   - Once automatically woken on completion, if `outputTruncated` is true, read additional chunks via `mcp_pi-partner_pi_status(runId, offset, limit)` as needed, and inspect `diffSummary` or `status(runId, diffFile)` plus `modifiedFiles` and command outputs before reporting final status.
   - If the run executed in an isolated `worktree`, review the diff/output and call `mcp_pi-partner_pi_sessions(action="apply_worktree", runId)` to apply changes back to the primary workspace (or `cleanup_worktree` to discard).
