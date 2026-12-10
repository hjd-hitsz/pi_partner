import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SessionHub } from "../session-hub.js";
import { checkForUpdate, installUpdate } from "../updater.js";
import { formatModelsListText, formatUpdateCheckText, THINKING_LEVEL_ENUM } from "./formatters.js";

export function registerManagementTools(server: McpServer, hub: SessionHub): void {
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
				thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Thinking level override or default"),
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
		async ({ action, force }, extra) => {
			if (action === "check") {
				const res = await checkForUpdate({ force, signal: extra.signal });
				return {
					content: [{ type: "text", text: formatUpdateCheckText(res) }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			const progressToken = extra._meta?.progressToken;
			const onProgress =
				progressToken !== undefined
					? ({ progress, total, message }: { progress: number; total: number; message: string }) => {
							void extra
								.sendNotification({
									method: "notifications/progress",
									params: {
										progressToken,
										progress,
										total,
										message,
									},
								})
								.catch(() => undefined);
						}
					: undefined;
			const res = await installUpdate({
				force,
				hasActiveRuns: () => hub.hasActiveRuns(),
				signal: extra.signal,
				onProgress,
			});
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
}
