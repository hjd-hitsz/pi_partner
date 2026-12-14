import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SessionHub } from "../session-hub.js";
import { getRunningVersion } from "../updater.js";
import { formatRunText, THINKING_LEVEL_ENUM } from "./formatters.js";

export function registerExecutionTools(server: McpServer, hub: SessionHub): void {
	registerAppTool(
		server,
		"execute",
		{
			title: "Execute in Pi Partner",
			description:
				"Sync active Antigravity context into Pi SessionManager and execute a substantial coding, refactoring, or build/test verification task with the user's configured Pi model (avoid delegating trivial single-file writes whose exact content is already known). Runs automatically as a native background task until completion—call `monitor` once in the same turn to open the right-hand live dashboard, do NOT set timers or poll status, and yield the turn to wait for automatic wakeup.",
			inputSchema: {
				task: z
					.string()
					.min(1)
					.describe(
						"Contract prompt for Pi specifying functional goal, target files/boundaries, constraints, and verification commands (avoid pasting full verbatim file contents for trivial writes)",
					),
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
				thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Optional thinking level override"),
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
				content: [
					{
						type: "text",
						text: res.aborted ? `Aborted run for ${res.conversationId}.` : `No active run for ${res.conversationId}.`,
					},
				],
				structuredContent: res,
			};
		},
	);

	registerAppTool(
		server,
		"monitor",
		{
			title: "Pi Partner Dashboard",
			description:
				"Open or refresh the interactive Pi Partner Side Panel (aux_pane) / Full-Page dashboard. Call once immediately after starting background `execute` to keep live progress docked on the right.",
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
			const skillsSnapshot = hub.getSkillsSnapshot({ conversationId });
			const active = hub.getStatus(conversationId);
			const version = getRunningVersion();
			return {
				content: [
					{
						type: "text",
						text: `Pi Partner Dashboard v${version} (${sessions.length} session(s), default=${modelsSnapshot.defaultModel ?? "none"}, enabled=${modelsSnapshot.enabledCount}/${modelsSnapshot.totalCount}, skills=${skillsSnapshot.loadedCount}/${skillsSnapshot.totalCount}).${active ? `\n${formatRunText(active)}` : ""}`,
					},
				],
				structuredContent: {
					version,
					sessions,
					active,
					skills: skillsSnapshot,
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
}
