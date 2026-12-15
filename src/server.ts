import fs from "node:fs";
import path from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerExecutionTools } from "./mcp/execution-tools.js";
import { registerManagementTools } from "./mcp/management-tools.js";
import { injectUiLanguageIntoHtml } from "./runtime-config.js";
import { SessionHub } from "./session-hub.js";
import { getRunningVersion } from "./updater.js";

const uiDir = path.resolve(import.meta.dirname, "ui");
const hub = new SessionHub();

const server = new McpServer(
	{
		name: "pi-partner",
		version: getRunningVersion(),
	},
	{
		instructions: [
			"Pi Partner delegates workspace coding, refactoring, bug fixes, test creation, and build/test verification to the user's configured local Pi Coding Agent models.",
			"- Handle pure Q&A and small deterministic edits (1–3 tool calls, or whenever the exact file content or diff is already known) directly using built-in tools—never use `execute` as a verbatim file-writing proxy.",
			"- Delegate substantial coding tasks (multi-file features, refactoring, boilerplate/test generation, batch edits, or iterative edit -> build/test -> fix loops) via `execute` (`mcp_pi-partner_pi_execute`) using a contract of goal, constraints, and verification commands (load `pi-delegate` for structured complex tasks).",
			"- `execute` runs automatically as a native Antigravity background task until full completion: omit `mode` and `waitSeconds`, call `monitor` (`mcp_pi-partner_pi_monitor`) once immediately in the same turn to open/refresh the live right-hand Side Panel (`aux_pane`), then end your turn and wait for automatic wakeup. NEVER use timers (`schedule`) or loops to poll `status`.",
			"- For parallel subtasks or isolated experiments, pass `fork: true` (or `branchId`) and/or `worktree: true` (default `smart` policy auto-isolates concurrent runs on the same repo in a git worktree). After a worktree run finishes, review its net-delta diff/output (`status(runId, diffFile)` / `status(runId, offset, limit)`) and explicitly call `sessions(action=\"apply_worktree\", runId)` to apply changes back (or `cleanup_worktree` to discard).",
			"- Long outputs from `execute`/`status` are block-safe truncated (default 6000 chars); use `status(runId, offset, limit)` to page through the remainder on demand.",
			"- Use `steer`, `abort`, or `status` (passing `runId` when multiple runs are active) only when the user explicitly asks to redirect, cancel, or inspect an active run.",
			"- Use `monitor`, `models`, or `sessions` (or load the `pi-monitor` skill) when the user asks to open the dashboard, switch local models/thinking levels, inspect synced context, manage branches/worktrees/sessions, or check plugin updates.",
		].join("\n"),
	},
);

function registerHtmlUi(name: string, uri: string, file: string) {
	registerAppResource(server, name, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
		contents: [
			{
				uri,
				mimeType: RESOURCE_MIME_TYPE,
				text: injectUiLanguageIntoHtml(fs.readFileSync(path.join(uiDir, file), "utf8"), hub.getUiLanguage()),
			},
		],
	}));
}

registerHtmlUi("Pi Partner Run Card", "ui://pi-partner/run-card.html", "run-card.html");
registerHtmlUi("Pi Partner Dashboard", "ui://pi-partner/dashboard.html", "dashboard.html");

registerExecutionTools(server, hub);
registerManagementTools(server, hub);

process.on("SIGINT", () => {
	hub.disposeAll();
	process.exit(0);
});
process.on("SIGTERM", () => {
	hub.disposeAll();
	process.exit(0);
});

const transport = new StdioServerTransport();
await server.connect(transport);
