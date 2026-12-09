import fs from "node:fs";
import path from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SessionHub } from "./session-hub.js";
import type { RunState, UpdateCheckResult } from "./types.js";
import { checkForUpdate, getRunningVersion, installUpdate } from "./updater.js";

const uiDir = path.resolve(import.meta.dirname, "ui");
const hub = new SessionHub();

const server = new McpServer({
	name: "pi-partner",
	version: getRunningVersion(),
});

function formatRunText(run: RunState): string {
	const lines = [
		`Run ${run.runId} [${run.status}] (${run.model ?? "unknown"}, thinking=${run.thinkingLevel ?? "off"})`,
		`Synced steps: ${run.syncedSteps} (${run.translatedMessages} messages), tools run: ${run.toolTrace.length}`,
	];
	if (run.modifiedFiles.length > 0) lines.push(`Modified files: ${run.modifiedFiles.join(", ")}`);
	if (run.usage) lines.push(`Tokens: in=${run.usage.input} out=${run.usage.output} total=${run.usage.totalTokens}`);
	if (run.error) lines.push(`Error: ${run.error}`);
	lines.push(`Log: ${run.logPath}`);
	if (run.outputText) lines.push("", run.outputText);
	return lines.join("\n");
}

function registerHtmlUi(name: string, uri: string, file: string) {
	registerAppResource(server, name, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
		contents: [
			{
				uri,
				mimeType: RESOURCE_MIME_TYPE,
				text: fs.readFileSync(path.join(uiDir, file), "utf8"),
			},
		],
	}));
}

registerHtmlUi("Pi Partner Run Card", "ui://pi-partner/run-card.html", "run-card.html");
registerHtmlUi("Pi Partner Dashboard", "ui://pi-partner/dashboard.html", "dashboard.html");

const thinkingEnum = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]);

registerAppTool(
	server,
	"execute",
	{
		title: "Execute in Pi Partner",
		description: "Sync active Antigravity context into Pi SessionManager and execute a coding task with the user's configured Pi model.",
		inputSchema: {
			task: z.string().min(1).describe("Scoped implementation or verification prompt for Pi"),
			conversationId: z.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
			cwd: z.string().optional().describe("Workspace directory override"),
			mode: z.enum(["sync", "async"]).optional().describe("sync waits up to waitSeconds; async returns immediately with runId"),
			waitSeconds: z.number().int().min(1).max(540).optional().describe("Sync wait timeout before detaching to running state (default 240)"),
			provider: z.string().optional().describe("Optional Pi provider override"),
			model: z.string().optional().describe("Optional Pi model ID override"),
			thinkingLevel: thinkingEnum.optional().describe("Optional thinking level override"),
			tools: z.array(z.string()).optional().describe("Optional Pi built-in tool allowlist override"),
		},
		_meta: {
			ui: { resourceUri: "ui://pi-partner/run-card.html" },
		},
	},
	async (args) => {
		const run = await hub.execute(args);
		return {
			content: [{ type: "text", text: formatRunText(run) }],
			structuredContent: run as unknown as Record<string, unknown>,
		};
	},
);

server.registerTool(
	"status",
	{
		title: "Pi Partner Run Status",
		description: "Check live or latest Pi Partner run status, tool trace, streamed output, modified files, and token usage.",
		inputSchema: {
			conversationId: z.string().optional(),
			runId: z.string().optional(),
		},
	},
	async ({ conversationId, runId }) => {
		const run = hub.getStatus(conversationId, runId);
		if (!run) {
			return {
				content: [{ type: "text", text: "No Pi Partner runs recorded for this conversation." }],
				structuredContent: { found: false },
			};
		}
		return {
			content: [{ type: "text", text: formatRunText(run) }],
			structuredContent: run as unknown as Record<string, unknown>,
		};
	},
);

server.registerTool(
	"steer",
	{
		title: "Steer Pi Partner",
		description: "Send mid-run steering guidance or a follow-up prompt to the active Pi session.",
		inputSchema: {
			message: z.string().min(1),
			delivery: z.enum(["steer", "followUp"]).optional().describe("steer interrupts after current tool; followUp queues after run"),
			conversationId: z.string().optional(),
		},
	},
	async ({ conversationId, message, delivery }) => {
		const res = await hub.steer(conversationId, message, delivery ?? "steer");
		return {
			content: [{ type: "text", text: `Sent ${res.delivery} message to conversation ${res.conversationId}.` }],
			structuredContent: res,
		};
	},
);

server.registerTool(
	"abort",
	{
		title: "Abort Pi Partner Run",
		description: "Abort the currently running Pi Partner execution cleanly.",
		inputSchema: {
			conversationId: z.string().optional(),
		},
	},
	async ({ conversationId }) => {
		const res = await hub.abort(conversationId);
		return {
			content: [{ type: "text", text: res.aborted ? `Aborted run for ${res.conversationId}.` : `No active run for ${res.conversationId}.` }],
			structuredContent: res,
		};
	},
);

registerAppTool(
	server,
	"monitor",
	{
		title: "Pi Partner Dashboard",
		description: "Open the interactive Pi Partner Side Panel / Full-Page monitoring dashboard.",
		inputSchema: {
			conversationId: z.string().optional(),
		},
		_meta: {
			ui: { resourceUri: "ui://pi-partner/dashboard.html" },
			"com.google.antigravity/ui": {
				entrypoints: [
					{ type: "aux_pane", title: "Pi Partner" },
					{ type: "global", title: "Pi Partner" },
				],
			},
		},
	},
	async ({ conversationId }) => {
		const sessions = hub.listSessions();
		const active = hub.getStatus(conversationId);
		const version = getRunningVersion();
		return {
			content: [
				{
					type: "text",
					text: `Pi Partner Dashboard v${version} (${sessions.length} session(s)).${active ? `\n${formatRunText(active)}` : ""}`,
				},
			],
			structuredContent: { version, sessions, active },
		};
	},
);

server.registerTool(
	"sessions",
	{
		title: "Manage Pi Partner Sessions",
		description: "List mapped sessions, inspect synced Antigravity-to-Pi context, compact history, or reset a session.",
		inputSchema: {
			action: z.enum(["list", "inspect", "compact", "reset"]),
			conversationId: z.string().optional(),
		},
	},
	async ({ action, conversationId }) => {
		if (action === "list") {
			const sessions = hub.listSessions();
			return {
				content: [{ type: "text", text: JSON.stringify(sessions, null, 2) }],
				structuredContent: { sessions },
			};
		}
		if (action === "inspect") {
			const info = hub.inspectSync(conversationId);
			return {
				content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
				structuredContent: info as unknown as Record<string, unknown>,
			};
		}
		if (action === "compact") {
			const res = await hub.compact(conversationId);
			return {
				content: [{ type: "text", text: `Compacted ${res.conversationId} (${res.tokensBefore} tokens).` }],
				structuredContent: res,
			};
		}
		const res = hub.reset(conversationId);
		return {
			content: [{ type: "text", text: `Reset Pi Partner session for ${res.conversationId}.` }],
			structuredContent: res,
		};
	},
);

server.registerTool(
	"models",
	{
		title: "Manage Pi Partner Models",
		description: "List available models from ~/.pi/agent/ or switch the active model and thinking level for a conversation.",
		inputSchema: {
			action: z.enum(["list", "set"]),
			conversationId: z.string().optional(),
			provider: z.string().optional(),
			model: z.string().optional(),
			thinkingLevel: thinkingEnum.optional(),
		},
	},
	async ({ action, conversationId, provider, model, thinkingLevel }) => {
		if (action === "list") {
			const models = await hub.listModels();
			return {
				content: [{ type: "text", text: models.map((m) => `${m.provider}/${m.id}`).join("\n") || "No configured models found." }],
				structuredContent: { models },
			};
		}
		if (!provider || !model) {
			throw new Error("Both provider and model are required for models action='set'.");
		}
		const res = await hub.setModel(conversationId, provider, model, thinkingLevel);
		return {
			content: [{ type: "text", text: `Switched ${res.conversationId} to ${res.model} (thinking=${res.thinkingLevel}).` }],
			structuredContent: res,
		};
	},
);

function formatUpdateCheckText(res: UpdateCheckResult): string {
	if (res.error) return `Update check error: ${res.error}`;
	if (res.pendingRestartVersion && !res.hasUpdate) {
		return `Pi Partner v${res.pendingRestartVersion} is already installed on disk (running v${res.currentVersion}). Restart the MCP server to activate.`;
	}
	if (res.hasUpdate) {
		const lines = [`Update available: v${res.currentVersion} -> v${res.latestVersion} (${res.releaseTag ?? ""}).`];
		if (!res.canAutoInstall && res.cannotInstallReason) lines.push(res.cannotInstallReason);
		if (res.releaseUrl) lines.push(`Release: ${res.releaseUrl}`);
		return lines.join("\n");
	}
	if (res.latestVersion) {
		return `Pi Partner v${res.currentVersion} is up to date (latest: v${res.latestVersion}).`;
	}
	return `Pi Partner v${res.currentVersion} — no GitHub releases published yet for ${res.repo}.`;
}

server.registerTool(
	"update",
	{
		title: "Check or Install Pi Partner Updates",
		description: "Check GitHub Releases for a newer Pi Partner version or download, verify, and install an upgrade.",
		inputSchema: {
			action: z.enum(["check", "install"]),
			force: z.boolean().optional().describe("Bypass cache on check or force reinstall of the latest release"),
		},
		_meta: {
			ui: { visibility: ["app"] },
		},
	},
	async ({ action, force }) => {
		if (action === "check") {
			const res = await checkForUpdate({ force });
			return {
				content: [{ type: "text", text: formatUpdateCheckText(res) }],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		}
		const res = await installUpdate({ force, hasActiveRuns: () => hub.hasActiveRuns() });
		return {
			content: [
				{
					type: "text",
					text: `Upgraded Pi Partner from v${res.previousVersion} to v${res.installedVersion} via ${res.method}. ${res.restartHint}`,
				},
			],
			structuredContent: res as unknown as Record<string, unknown>,
		};
	},
);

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
