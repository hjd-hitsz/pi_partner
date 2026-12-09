---
name: pi-monitor
description: Open the Pi Partner interactive dashboard, inspect synced Antigravity-to-Pi context, manage persistent sessions, or switch local models.
---
# Monitor & Configure Pi Partner

Use `pi-partner_pi` tools to inspect or control the local Pi executor:
- Call `monitor` to launch the interactive Pi Partner dashboard in Antigravity App's Side Panel (including checking and installing plugin updates from GitHub Releases).
- Call `sessions` (`list`, `inspect`, `compact`, `reset`) to inspect mapped sessions or preview translated Antigravity context.
- Call `models` (`list`, `set_default`, `set`, `use_default`, `set_enabled`) to view models from `~/.pi/agent/`, configure the global default model/thinking level, set or clear a per-conversation model override, or enable/disable models in the model list.
