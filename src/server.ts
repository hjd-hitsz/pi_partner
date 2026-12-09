import fs from "node:fs";
import path from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SessionHub } from "./session-hub.js";
import type { ModelsSnapshot, RunState, UpdateCheckResult } from "./types.js";
import { checkForUpdate, getRunningVersion, installUpdate } from "./updater.js";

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
			"- For workspace edits or build/test loops, delegate via `execute` (`mcp_pi-partner_pi_execute`) rather than editing files directly (load the `pi-delegate` skill for structured complex tasks).",
			"- `execute` runs automatically as a native Antigravity background task until full completion: omit `mode` and `waitSeconds`, end your turn after calling `execute`, and wait for automatic wakeup. NEVER use timers (`schedule`) or loops to poll `status`.",
			"- Use `steer`, `abort`, or `status` only when the user explicitly asks to redirect, cancel, or inspect an active run.",
			"- Use `monitor`, `models`, or `sessions` (or load the `pi-monitor` skill) when the user asks to open the dashboard, switch local models/thinking levels, inspect synced context, manage sessions, or check plugin updates.",
		].join("\n"),
	},
);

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
		description:
			"Sync active Antigravity context into Pi SessionManager and execute a coding task with the user's configured Pi model. Runs automatically as a native background task until completion—do NOT set timers or poll status; yield the turn and wait for automatic wakeup.",
		inputSchema: {
			task: z.string().min(1).describe("Scoped implementation or verification prompt for Pi"),
			conversationId: z.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
			cwd: z.string().optional().describe("Workspace directory override"),
			mode: z
				.enum(["sync", "async"])
				.optional()
				.describe(
					"Omit by default (runs to completion inside Antigravity's native background task). Only pass 'async' on non-Antigravity hosts lacking background MCP support.",
				),
			waitSeconds: z
				.number()
				.int()
				.min(1)
				.max(3600)
				.optional()
				.describe("Optional explicit wait timeout in seconds before detaching; omit to wait until full completion."),
			provider: z.string().optional().describe("Optional Pi provider override"),
			model: z.string().optional().describe("Optional Pi model ID override"),
			thinkingLevel: thinkingEnum.optional().describe("Optional thinking level override"),
			tools: z.array(z.string()).optional().describe("Optional Pi built-in tool allowlist override"),
		},
		_meta: {
			ui: { resourceUri: "ui://pi-partner/run-card.html" },
		},
	},
	async (args, extra) => {
		const progressToken = extra._meta?.progressToken;
		const onProgress =
			progressToken !== undefined
				? ({ progress, message }: { progress: number; message: string }) => {
						void extra
							.sendNotification({
								method: "notifications/progress",
								params: {
									progressToken,
									progress,
									message,
								},
							})
							.catch(() => undefined);
					}
				: undefined;

		const run = await hub.execute({
			...args,
			signal: extra.signal,
			onProgress,
		});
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
		description:
			"Check live or latest Pi Partner run status, tool trace, streamed output, modified files, and token usage. Use for on-demand inspection only—never poll in a timer loop while execute runs in the background.",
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
		const [sessions, modelsSnapshot] = await Promise.all([
			hub.listSessions(),
			hub.getModelsSnapshot({ includeDisabled: true }),
		]);
		const active = hub.getStatus(conversationId);
		const version = getRunningVersion();
		return {
			content: [
				{
					type: "text",
					text: `Pi Partner Dashboard v${version} (${sessions.length} session(s), default=${modelsSnapshot.defaultModel ?? "none"}, enabled=${modelsSnapshot.enabledCount}/${modelsSnapshot.totalCount}).${active ? `\n${formatRunText(active)}` : ""}`,
				},
			],
			structuredContent: {
				version,
				sessions,
				active,
				models: modelsSnapshot.models,
				defaultModel: modelsSnapshot.defaultModel,
				defaultSource: modelsSnapshot.defaultSource,
				defaultThinkingLevel: modelsSnapshot.defaultThinkingLevel,
				enabledCount: modelsSnapshot.enabledCount,
				totalCount: modelsSnapshot.totalCount,
			},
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
			const sessions = await hub.listSessions();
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

function formatModelsListText(snapshot: ModelsSnapshot, includeDisabled?: boolean): string {
	const lines: string[] = [];
	const defLabel = snapshot.defaultModel
		? `${snapshot.defaultModel} (${snapshot.defaultSource}, thinking=${snapshot.defaultThinkingLevel})`
		: "none";
	lines.push(`Default: ${defLabel}`);
	lines.push(`Enabled: ${snapshot.enabledCount}/${snapshot.totalCount}`);
	if (snapshot.models.length === 0) {
		lines.push(
			snapshot.totalCount > 0
				? "No enabled models. Pass includeDisabled=true or enable models with action='set_enabled'."
				: "No configured models found.",
		);
		return lines.join("\n");
	}
	for (const m of snapshot.models) {
		const tags: string[] = [];
		if (m.isDefault) tags.push("default");
		if (includeDisabled) tags.push(m.enabled ? "enabled" : "disabled");
		const suffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
		lines.push(`${m.key}${suffix}`);
	}
	const hiddenDisabled = snapshot.totalCount - snapshot.enabledCount;
	if (!includeDisabled && hiddenDisabled > 0) {
		lines.push(`(${hiddenDisabled} disabled model(s) hidden; pass includeDisabled=true to show all)`);
	}
	return lines.join("\n");
}

server.registerTool(
	"models",
	{
		title: "Manage Pi Partner Models",
		description:
			"List models from ~/.pi/agent/, configure the global default model/thinking level, set or clear a per-conversation model override, or enable/disable models in the model list.",
		inputSchema: {
			action: z.enum(["list", "set_default", "set", "use_default", "set_enabled"]),
			conversationId: z.string().optional().describe("Conversation UUID (used for action='set' and 'use_default')"),
			provider: z.string().optional().describe("Pi provider ID"),
			model: z.string().optional().describe("Model ID or provider/model key"),
			thinkingLevel: thinkingEnum.optional().describe("Thinking level override or default"),
			includeDisabled: z.boolean().optional().describe("Include disabled models when action='list'"),
			enabled: z.boolean().optional().describe("Enable/disable target model or provider for action='set_enabled'"),
			enable: z.array(z.string()).optional().describe("Model keys/IDs to enable for action='set_enabled'"),
			disable: z.array(z.string()).optional().describe("Model keys/IDs to disable for action='set_enabled'"),
			enabledModels: z.array(z.string()).optional().describe("Exact allowlist of model keys/IDs to keep enabled"),
			disabledModels: z.array(z.string()).optional().describe("Exact list of model keys/IDs to disable"),
		},
	},
	async ({
		action,
		conversationId,
		provider,
		model,
		thinkingLevel,
		includeDisabled,
		enabled,
		enable,
		disable,
		enabledModels,
		disabledModels,
	}) => {
		if (action === "list") {
			const snapshot = await hub.getModelsSnapshot({ includeDisabled });
			return {
				content: [{ type: "text", text: formatModelsListText(snapshot, includeDisabled) }],
				structuredContent: snapshot as unknown as Record<string, unknown>,
			};
		}
		if (action === "set_default") {
			const res = await hub.setDefaultModel({ provider, model, thinkingLevel });
			const autoNote = res.autoEnabled ? " (auto-enabled in model list)" : "";
			return {
				content: [
					{
						type: "text",
						text: `Global default model set to ${res.defaultModel ?? "none"} (thinking=${res.defaultThinkingLevel})${autoNote}.`,
					},
				],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		}
		if (action === "set") {
			if (!model) {
				throw new Error("model (with optional provider or provider/model key) is required for models action='set'.");
			}
			const res = await hub.setModel(conversationId, provider, model, thinkingLevel);
			return {
				content: [
					{
						type: "text",
						text: `Switched conversation ${res.conversationId} to custom override ${res.model} (thinking=${res.thinkingLevel}).`,
					},
				],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		}
		if (action === "use_default") {
			const res = await hub.clearSessionModel(conversationId);
			return {
				content: [
					{
						type: "text",
						text: `Conversation ${res.conversationId} now follows global default ${res.model ?? "none"} (thinking=${res.thinkingLevel}).`,
					},
				],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		}
		const res = await hub.setEnabledModels({
			provider,
			model,
			enabled,
			enable,
			disable,
			enabledModels,
			disabledModels,
		});
		const notes: string[] = [];
		if (res.defaultChangedTo === null) notes.push("global default cleared (no enabled models left)");
		else if (res.defaultChangedTo) notes.push(`global default switched to ${res.defaultChangedTo}`);
		if (res.clearedOverrides.length > 0) notes.push(`cleared ${res.clearedOverrides.length} session override(s)`);
		const suffix = notes.length > 0 ? ` (${notes.join("; ")})` : "";
		return {
			content: [
				{
					type: "text",
					text: `Updated enabled models: ${res.enabledCount}/${res.totalCount} enabled${suffix}.`,
				},
			],
			structuredContent: res as unknown as Record<string, unknown>,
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
