---
name: pi-delegate
description: Delegate a scoped implementation, refactoring, or debugging task to the local Pi Coding Agent executor and verify the resulting changes.
---
# Delegate Task to Pi Partner

1. Summarize the goal, target file paths, constraints, and exact verification commands (tests/lint/build).
2. Call `pi-partner_pi`'s `execute` tool with a crisp `task` prompt (and optional `provider`/`model`/`thinkingLevel` if requested).
3. If `execute` returns `status: "running"`, poll with `status` or open `monitor` until completion; use `steer` if requirements change mid-run.
4. Once completed, review `modifiedFiles` and command outputs directly in the workspace before reporting final status.
